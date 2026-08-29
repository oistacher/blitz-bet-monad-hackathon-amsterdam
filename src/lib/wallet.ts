import { useEffect, useState } from 'react'
import { type Abi, createPublicClient, createWalletClient, custom, http, keccak256, stringToBytes } from 'viem'
import { monadTestnet } from 'viem/chains'
import type { Claim } from './settlement'

/**
 * MetaMask layer for the wallet path. The paper book never waits on the
 * browser wallet any more than it waits on the custodial mirror: every entry
 * point here throws or resolves, never blocks a trade.
 *
 * Chain params come from viem's bundled monadTestnet definition (id 10143,
 * https://testnet-rpc.monad.xyz, MON, https://testnet.monadexplorer.com) which
 * mirrors the official docs' network-information page.
 */

export const MONAD_CHAIN_ID = 10143
/** The wallet stakes its own wei, not the house's — override via VITE_STAKE_WEI.
    Default 0.0001 MON: dirt cheap on purpose, so a demo wallet lasts thousands
    of bets and the on-chain mirror never becomes the thing that says no. */
export const STAKE_WEI = BigInt(String(import.meta.env.VITE_STAKE_WEI ?? '100000000000000'))
export const OUTCOME_YES = 1
export const OUTCOME_NO = 2

/**
 * The vault the browser signs against. The user's MetaMask is the oracle, so
 * this is the one address the whole serverless flow needs. Override via
 * VITE_MARKET_ADDRESS; the default is the fresh vault deployed for the demo
 * (oracle = 0x6B07…DB04, no orphan history).
 */
export const MARKET_ADDRESS: `0x${string}` =
  (import.meta.env.VITE_MARKET_ADDRESS as `0x${string}` | undefined) ?? '0x0F4b42cBDe4713bc9B265a1A1Bf144998CcACBC5'

/** Public RPC for read-only calls; VITE_MONAD_RPC_URL wins over the default. */
export const MONAD_RPC_URL = (import.meta.env.VITE_MONAD_RPC_URL as string | undefined) ?? 'https://testnet-rpc.monad.xyz'

/** Betting window the browser-oracle opens every market with (fixed at creation). */
export const BETTING_WINDOW_S = 60
const MASK64 = (1n << 64n) - 1n

/* ------------------------------------------------------------------ */
/* market id derivation                                                */
/* ------------------------------------------------------------------ */

/**
 * Canonical key of the binary market a claim belongs to. Capture and blunder
 * drop their `want`: "does White capture?" is one market, and a bet on "no"
 * is a NO stake in that market's pool, not a market of its own — that is what
 * puts the yes-money and the no-money in the same pot.
 */
export function claimKeyOf(claim: Claim): string {
  switch (claim.kind) {
    case 'capture':
      return `capture:${claim.color}`
    case 'blunder':
      return `blunder:${claim.color}`
    case 'piece':
      return `piece:${claim.color}:${claim.want}`
    case 'horizon':
      return `horizon:${claim.from}:${claim.to === null ? 'inf' : claim.to}`
    case 'winner':
      return `winner:${claim.want}`
  }
}

/**
 * Which side of that market a position takes. A buy of a `want: false`
 * outcome backs the complement, and a sell backs the complement of whatever
 * the outcome backs.
 */
export function outcomeForClaim(claim: Claim, side: 'buy' | 'sell'): number {
  const backs = claim.kind === 'capture' || claim.kind === 'blunder' ? claim.want : true
  const yes = side === 'buy' ? backs : !backs
  return yes ? OUTCOME_YES : OUTCOME_NO
}

/** Truth of the canonical claim, recovered from the settled position's own result. */
export function canonicalWon(claim: Claim, side: 'buy' | 'sell', won: boolean): boolean {
  return outcomeForClaim(claim, side) === OUTCOME_YES ? won : !won
}

/**
 * The ply a claim's market is keyed on. Per-move claims are keyed on the ply
 * of the move that answers them — a two-ply bet placed before the reply and a
 * one-ply bet placed after it are the same question, and belong in the same
 * pool. A horizon window is relative to where it opened, so it keeps that
 * ply; the winner of a game is one question for the whole game, so every
 * winner fill pools at ply zero.
 */
export function marketPlyFor(claim: Claim, openedAtPly: number, settlesAtPly: number): number {
  if (claim.kind === 'winner') return 0
  if (claim.kind === 'horizon') return openedAtPly
  return settlesAtPly
}

/** Decimal uint256 id, masked to 64 bits. `marketPly` comes from marketPlyFor. */
export function deriveMarketId(gameId: string, marketPly: number, claim: Claim): string {
  const h = keccak256(stringToBytes(`${gameId}|${marketPly}|${claimKeyOf(claim)}`))
  return (BigInt(h) & MASK64).toString(10)
}

/* Minimal EIP-1193 surface; full provider types are not worth a dep. */
export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<unknown>
  on?: (event: string, listener: (...args: never[]) => void) => void
  removeListener?: (event: string, listener: (...args: never[]) => void) => void
}
declare global {
  interface Window {
    ethereum?: Eip1193Provider
  }
}

export interface WalletState {
  account: `0x${string}` | null
  chainId: number | null
  connecting: boolean
  error: string | null
}

const hex = (n: number) => `0x${n.toString(16)}`

/* ------------------------------------------------------------------ */
/* module cache — wallet identity survives route-less remounts         */
/* ------------------------------------------------------------------ */

let provider: Eip1193Provider | null = null
const cache: { account: string | null; chainId: number | null } = { account: null, chainId: null }
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

export function detectEthereum(): Eip1193Provider | null {
  if (provider) return provider
  const eth = typeof window !== 'undefined' ? window.ethereum : undefined
  if (!eth) return null
  provider = eth
  // Re-source identity when MetaMask itself changes it (network switch,
  // account switch, lock). Errors here are cosmetic, never fatal.
  eth.on?.('accountsChanged', (accounts) => {
    cache.account = (accounts[0] as string | undefined) ?? null
    emit()
  })
  eth.on?.('chainChanged', (cid) => {
    cache.chainId = Number(cid)
    emit()
  })
  return provider
}

/** Public client on the Monad testnet RPC; shared by all read-only calls. */
let publicClient: ReturnType<typeof createPublicClient> | null = null
export function monadPublicClient() {
  if (!publicClient) {
    publicClient = createPublicClient({ chain: monadTestnet, transport: http(MONAD_RPC_URL) })
  }
  return publicClient
}

/* ------------------------------------------------------------------ */
/* connect / chain                                                     */
/* ------------------------------------------------------------------ */

export async function connectWallet(): Promise<{ account: `0x${string}`; chainId: number }> {
  const eth = detectEthereum()
  if (!eth) throw new Error('MetaMask not detected — install it or open the site in a wallet browser')
  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  const account = accounts[0] as `0x${string}` | undefined
  if (!account) throw new Error('MetaMask returned no account')
  cache.account = account
  if (cache.chainId === null) {
    const current = Number(await eth.request({ method: 'eth_chainId' }))
    cache.chainId = current
  }
  emit()
  return { account, chainId: cache.chainId }
}

/**
 * Point the wallet at Monad testnet 10143. Switch first; MetaMask answers the
 * switch with 4901 for an unknown chain, so we add it and switch again.
 */
export async function ensureMonadChain(): Promise<number> {
  const eth = detectEthereum()
  if (!eth) throw new Error('MetaMask not detected — install it or open the site in a wallet browser')
  const chainId = Number(await eth.request({ method: 'eth_chainId' }))
  cache.chainId = chainId
  if (chainId === MONAD_CHAIN_ID) return chainId
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex(MONAD_CHAIN_ID) }] })
  } catch (err) {
    const message = String((err as { message?: string } | null)?.message ?? err)
    if (/user rejected|4001/i.test(message)) throw err
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: hex(monadTestnet.id),
          chainName: monadTestnet.name,
          nativeCurrency: monadTestnet.nativeCurrency,
          rpcUrls: monadTestnet.rpcUrls.default.http,
          blockExplorerUrls: [monadTestnet.blockExplorers.default.url],
        },
      ],
    })
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex(MONAD_CHAIN_ID) }] })
  }
  cache.chainId = Number(await eth.request({ method: 'eth_chainId' }))
  emit()
  return cache.chainId as number
}

function walletClient() {
  const eth = detectEthereum()
  if (!eth) throw new Error('MetaMask not detected — install it or open the site in a wallet browser')
  if (!cache.account) throw new Error('wallet not connected')
  return createWalletClient({ account: cache.account as `0x${string}`, chain: monadTestnet, transport: custom(eth) })
}

/* ------------------------------------------------------------------ */
/* writes                                                              */
/* ------------------------------------------------------------------ */

/* Hand-picked slice of shared/abi.json — the wallet bets, claims, and (as the
   oracle) creates, resolves and cancels. */
const WALLET_ABI = [
  {
    type: 'function',
    name: 'createMarket',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'marketId', type: 'uint256' },
      { name: 'bettingEndsAt', type: 'uint64' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'placeBet',
    stateMutability: 'payable',
    inputs: [
      { name: 'marketId', type: 'uint256' },
      { name: 'outcome', type: 'uint8' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'resolveMarket',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'marketId', type: 'uint256' },
      { name: 'winningOutcome', type: 'uint8' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'cancelMarket',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'marketId', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'claimReward',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'marketId', type: 'uint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'getMarket',
    stateMutability: 'view',
    inputs: [{ name: 'marketId', type: 'uint256' }],
    outputs: [
      { name: 'state', type: 'uint8' },
      { name: 'yesTotal', type: 'uint256' },
      { name: 'noTotal', type: 'uint256' },
      { name: 'winningOutcome', type: 'uint8' },
      { name: 'bettingEndsAt', type: 'uint64' },
    ],
  },
  {
    type: 'function',
    name: 'getClaimable',
    stateMutability: 'view',
    inputs: [
      { name: 'marketId', type: 'uint256' },
      { name: 'bettor', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
  /* Custom errors, so viem decodes reverts to names the tolerance checks match. */
  { type: 'error', name: 'BettingStillOpen', inputs: [] },
  { type: 'error', name: 'AlreadyResolved', inputs: [] },
  { type: 'error', name: 'WinningPoolEmpty', inputs: [] },
  { type: 'error', name: 'AlreadyClaimed', inputs: [] },
  { type: 'error', name: 'NothingToClaim', inputs: [] },
  { type: 'error', name: 'MarketNotOpen', inputs: [] },
  { type: 'error', name: 'InvalidAmount', inputs: [] },
  { type: 'error', name: 'InvalidOutcome', inputs: [] },
] as const satisfies Abi

/* ------------------------------------------------------------------ */
/* browser oracle — create / resolve / cancel, all signed by the wallet */
/* ------------------------------------------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nowS = () => Math.floor(Date.now() / 1000)
const errMsg = (err: unknown) => String((err as { message?: string } | null)?.message ?? err)

/* Every tolerance check matches the error NAME and its 4-byte SELECTOR both:
   viem only decodes a revert into a name when the wallet hands the revert data
   back in a shape it recognises, and a wallet that does not leaves us with the
   raw selector in the message. The selectors are keccak("Name()")[0:4]. */
const ERR_BETTING_STILL_OPEN = /0xc0bb38b2|BettingStillOpen/i
const ERR_ALREADY_RESOLVED = /0x6d5703c2|AlreadyResolved/i
const ERR_WINNING_POOL_EMPTY = /0x3baa7b9f|WinningPoolEmpty/i
const ERR_NOTHING_FOR_CLAIMER = /0x969bf728|NothingToClaim|0x646cf558|AlreadyClaimed/i
const ERR_MARKET_NOT_OPEN = /0xc02d38cc|MarketNotOpen/i

/** Read one market: [state, yesTotal, noTotal, winningOutcome, bettingEndsAt]. */
async function readMarket(marketId: string) {
  return await monadPublicClient().readContract({
    address: MARKET_ADDRESS,
    abi: WALLET_ABI,
    functionName: 'getMarket',
    args: [BigInt(marketId)],
  })
}

/** Sign one write against the vault with the connected wallet. */
async function writeMarket(functionName: string, args: readonly unknown[], value?: bigint): Promise<`0x${string}`> {
  const client = walletClient()
  const call: Record<string, unknown> = { address: MARKET_ADDRESS, abi: WALLET_ABI, functionName, args }
  if (value !== undefined) call.value = value
  return await client.writeContract(call as never)
}

/* Fills in flight, by marketId. A per-move claim can settle on the very next
   ply — long before a human has signed the create and bet the fill needs — and
   the resolve that follows must wait for that fill rather than read an empty
   slot and conclude the market was never mirrored. */
const pendingFills = new Map<string, Promise<unknown>>()

async function awaitPendingFill(marketId: string): Promise<boolean> {
  const pending = pendingFills.get(marketId)
  if (!pending) return false
  await pending
  return true
}

/* A tiny serial queue so the UI never blocks on a pending tx: each action is
   fire-and-forget, retried on its own clock, failures only console.warn. */
interface PendingAction { label: string; run: () => Promise<void> }
let queue: PendingAction[] = []
let draining = false

function enqueue(action: PendingAction) {
  queue.push(action)
  void drain()
}

async function drain() {
  if (draining) return
  draining = true
  while (queue.length > 0) {
    const action = queue.shift()!
    try {
      await action.run()
    } catch (err) {
      console.warn(`[oracle] ${action.label}: ${errMsg(err)}`)
    }
  }
  draining = false
}

/**
 * The browser is the oracle: before the wallet spends wei on a market it must
 * exist. Read bettingEndsAt; create when absent; then keep reading until the
 * market is visible — a lagging replicated RPC can answer eth_call with a stale
 * view that still reports bettingEndsAt 0, which placeBet would read as
 * BettingStillOpen (0xc0bb38b2).
 */
async function ensureMarketCreated(marketId: string): Promise<void> {
  const id = BigInt(marketId)
  const [, , , , ends] = await readMarket(marketId)
  if (ends !== 0n) return
  let createErr: unknown = null
  try {
    await writeMarket('createMarket', [id, BigInt(nowS() + BETTING_WINDOW_S)])
  } catch (err) {
    // Two rapid fills on the same market race their creates; the loser's
    // revert is fine as long as somebody's create becomes visible below.
    createErr = err
  }
  for (let i = 0; i < 40; i += 1) {
    const [, , , , visible] = await readMarket(marketId)
    if (visible !== 0n) return
    await sleep(250)
  }
  throw createErr ?? new Error('createMarket not visible after wait')
}

/** ensure-create then placeBet, retrying the lagging-replica BettingStillOpen. */
export async function placeBetWithCreate(marketId: string, outcome: number, stakeWei: bigint): Promise<string> {
  await ensureMarketCreated(marketId)
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await writeMarket('placeBet', [BigInt(marketId), outcome], stakeWei)
    } catch (err) {
      const msg = errMsg(err)
      if (attempt >= 5 || !ERR_BETTING_STILL_OPEN.test(msg)) throw err
      await sleep(1000 * (attempt + 1))
    }
  }
}

/**
 * Resolve a market the paper book just settled. resolveMarket is gated on the
 * betting window closing, so this polls until bettingEndsAt passes, then signs.
 * AlreadyResolved is terminal; WinningPoolEmpty means the contract wants a
 * refund instead, so it falls through to cancelMarket.
 */
export function enqueueResolve(marketId: string, outcomeWon: boolean): void {
  enqueue({
    label: `resolve ${marketId}`,
    run: async () => {
      const winning = outcomeWon ? OUTCOME_YES : OUTCOME_NO
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const [state, , , , ends] = await readMarket(marketId)
        if (state !== 0) return // already resolved or cancelled
        if (ends === 0n) {
          // Not on chain yet: wait out an in-flight fill and re-read, or give
          // up for good when no fill was ever mirrored to this market.
          if (await awaitPendingFill(marketId)) continue
          return
        }
        if (nowS() < Number(ends)) {
          await sleep(2000)
          continue
        }
        try {
          await writeMarket('resolveMarket', [BigInt(marketId), winning])
          return
        } catch (err) {
          const msg = errMsg(err)
          if (ERR_ALREADY_RESOLVED.test(msg)) return
          if (ERR_WINNING_POOL_EMPTY.test(msg)) {
            enqueueCancel(marketId)
            return
          }
          if (ERR_BETTING_STILL_OPEN.test(msg)) {
            await sleep(2000)
            continue
          }
          throw err
        }
      }
    },
  })
}

/** Refund a market the stream never answered (game ended). Tolerates AlreadyResolved. */
export function enqueueCancel(marketId: string): void {
  enqueue({
    label: `cancel ${marketId}`,
    run: async () => {
      let [state, , , , ends] = await readMarket(marketId)
      if (ends === 0n && (await awaitPendingFill(marketId))) {
        ;[state, , , , ends] = await readMarket(marketId)
      }
      if (state !== 0 || ends === 0n) return // settled elsewhere, or never made it on chain
      try {
        await writeMarket('cancelMarket', [BigInt(marketId)])
      } catch (err) {
        const msg = errMsg(err)
        if (!ERR_ALREADY_RESOLVED.test(msg) && !ERR_MARKET_NOT_OPEN.test(msg)) throw err
      }
    },
  })
}

/** Pull the wallet's payout for one settled market. Reverts are success here. */
export async function claimMarketOnChain(marketId: string): Promise<string | null> {
  try {
    return await writeMarket('claimReward', [BigInt(marketId)])
  } catch (err) {
    if (ERR_NOTHING_FOR_CLAIMER.test(errMsg(err))) return null
    throw err
  }
}

/**
 * Whether this market ever made it on chain. A position filled before the
 * wallet connected settles on paper only; its claimable entry has no vault
 * market behind it and would otherwise sit in the claim list forever.
 */
export async function marketExists(marketId: string): Promise<boolean> {
  try {
    const [, , , , ends] = await readMarket(marketId)
    return ends !== 0n
  } catch {
    return true // cannot read — keep the entry rather than drop a real payout
  }
}

/** Native MON balance of the wallet, as a wei string (null when unknown). */
export async function fetchWalletBalance(account: string): Promise<string | null> {
  try {
    return (await monadPublicClient().getBalance({ address: account as `0x${string}` })).toString()
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* useWallet                                                           */
/* ------------------------------------------------------------------ */

/**
 * One subscription source for the whole app. The bar and the trade path both
 * read this, so the account is always the module-cache truth.
 */
export function useWallet(): WalletState {
  const [snap, setSnap] = useState<WalletState>(() => ({
    account: (cache.account as `0x${string}` | null),
    chainId: cache.chainId,
    connecting: false,
    error: null,
  }))
  useEffect(() => {
    const sync = () => setSnap((s) => ({ ...s, account: (cache.account as `0x${string}` | null), chainId: cache.chainId }))
    listeners.add(sync)
    detectEthereum()
    return () => { listeners.delete(sync) }
  }, [])
  return snap
}

/* ------------------------------------------------------------------ */
/* fill mirror for the wallet path                                     */
/* ------------------------------------------------------------------ */

/** Everything the chain needs to know about one paper fill. */
export interface MirrorFill {
  gameId: string
  /** From marketPlyFor — the ply the claim's market is keyed on. */
  marketPly: number
  claim: Claim
  side: 'buy' | 'sell'
}

/**
 * Serverless wallet fill: the browser is the oracle, so it creates the market
 * itself before signing placeBet with the wallet's own stake. The first fill
 * on a fresh market signs two transactions (createMarket, then placeBet).
 * While it runs, the fill is registered so a resolve racing it waits instead
 * of concluding the market does not exist.
 */
export async function placeViaWalletOracle(req: MirrorFill, stakeWei: bigint): Promise<string | null> {
  const marketId = deriveMarketId(req.gameId, req.marketPly, req.claim)
  const fill = placeBetWithCreate(marketId, outcomeForClaim(req.claim, req.side), stakeWei)
  pendingFills.set(marketId, fill.catch(() => undefined))
  try {
    return await fill
  } finally {
    pendingFills.delete(marketId)
  }
}