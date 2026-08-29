import { useEffect, useState } from 'react'
import { type Abi, createPublicClient, createWalletClient, custom, http, keccak256, stringToBytes } from 'viem'
import { monadTestnet } from 'viem/chains'
import type { ChainTradeRequest } from './chain'
import { prepareMarket } from './chain'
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
/** The wallet stakes its own wei, not the house's — override via VITE_STAKE_WEI. */
export const STAKE_WEI = BigInt(String(import.meta.env.VITE_STAKE_WEI ?? '1000000000000000'))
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
/* market id derivation — must match server/onchain.js exactly         */
/* ------------------------------------------------------------------ */

export function claimKeyOf(claim: Claim): string {
  if (claim.kind === 'capture') return `capture:${claim.want ? 'yes' : 'no'}`
  if (claim.kind === 'piece') return `piece:${claim.color}:${claim.want}`
  return `horizon:${claim.from}:${claim.to === null ? 'inf' : claim.to}`
}

/** Decimal uint256 id, masked to 64 bits like the server derives it. */
export function deriveMarketId(gameId: string, openedAtPly: number, claim: Claim): string {
  const h = keccak256(stringToBytes(`${gameId}|${openedAtPly}|${claimKeyOf(claim)}`))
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
  if (!eth) throw new Error('MetaMask not detected — using house wallet')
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
  if (!eth) throw new Error('MetaMask not detected — using house wallet')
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
  if (!eth) throw new Error('MetaMask not detected — using house wallet')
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

export interface StakeRequest {
  marketId: string
  /** Vault address, as reported by /api/onchain/prepare in live mode. */
  marketAddress: string | null
  outcome: number
  stakeWei: bigint
}

/** Ask the wallet to sign placeBet against the vault the server points at. */
export async function placeStakeOnchain(req: StakeRequest): Promise<string> {
  if (!req.marketAddress) throw new Error('market address unknown — cannot place wallet stake')
  const client = walletClient()
  return await client.writeContract({
    address: req.marketAddress as `0x${string}`,
    abi: WALLET_ABI,
    functionName: 'placeBet',
    args: [BigInt(req.marketId), req.outcome],
    value: req.stakeWei,
  })
}

/**
 * Wallet-side pull payment. Reverts here are usually a market the server
 * already collected or that pays nothing — both are success for the user.
 */
export async function claimViaWallet(marketAddress: string, marketId: string): Promise<string | null> {
  const client = walletClient()
  try {
    return await client.writeContract({
      address: marketAddress as `0x${string}`,
      abi: WALLET_ABI,
      functionName: 'claimReward',
      args: [BigInt(marketId)],
    })
  } catch (err) {
    if (/NothingToClaim|AlreadyClaimed/i.test(String((err as { message?: string } | null)?.message ?? err))) {
      return null
    }
    throw err
  }
}

/* ------------------------------------------------------------------ */
/* browser oracle — create / resolve / cancel, all signed by the wallet */
/* ------------------------------------------------------------------ */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nowS = () => Math.floor(Date.now() / 1000)
const errMsg = (err: unknown) => String((err as { message?: string } | null)?.message ?? err)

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
  await writeMarket('createMarket', [id, BigInt(nowS() + BETTING_WINDOW_S)])
  for (let i = 0; i < 40; i += 1) {
    const [, , , , visible] = await readMarket(marketId)
    if (visible !== 0n) return
    await sleep(250)
  }
  throw new Error('createMarket not visible after wait')
}

/** ensure-create then placeBet, retrying the lagging-replica BettingStillOpen. */
export async function placeBetWithCreate(marketId: string, outcome: number, stakeWei: bigint): Promise<string> {
  await ensureMarketCreated(marketId)
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await writeMarket('placeBet', [BigInt(marketId), outcome], stakeWei)
    } catch (err) {
      const msg = errMsg(err)
      if (attempt >= 5 || !/0xc0bb38b2|BettingStillOpen/i.test(msg)) throw err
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
        if (ends === 0n) return // market never made it on chain
        if (nowS() < Number(ends)) {
          await sleep(2000)
          continue
        }
        try {
          await writeMarket('resolveMarket', [BigInt(marketId), winning])
          return
        } catch (err) {
          const msg = errMsg(err)
          if (/AlreadyResolved/i.test(msg)) return
          if (/WinningPoolEmpty/i.test(msg)) {
            enqueueCancel(marketId)
            return
          }
          if (/0xc0bb38b2|BettingStillOpen/i.test(msg)) {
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
      const [state] = await readMarket(marketId)
      if (state !== 0) return
      try {
        await writeMarket('cancelMarket', [BigInt(marketId)])
      } catch (err) {
        if (!/AlreadyResolved/i.test(errMsg(err))) throw err
      }
    },
  })
}

/** Pull the wallet's payout for one settled market. Reverts are success here. */
export async function claimMarketOnChain(marketId: string): Promise<string | null> {
  try {
    return await writeMarket('claimReward', [BigInt(marketId)])
  } catch (err) {
    if (/NothingToClaim|AlreadyClaimed/i.test(errMsg(err))) return null
    throw err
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
/* claim mirror for the wallet path                                    */
/* ------------------------------------------------------------------ */

// Kept here so App's trade path stays a one-liner: prepare first (the oracle
// guarantees the market exists before we spend wallet wei on it), then stake.
export async function placeViaWallet(req: ChainTradeRequest, outcome: number, stakeWei: bigint): Promise<string | null> {
  const prep = await prepareMarket({ gameId: req.gameId, claim: req.claim, openedAtPly: req.openedAtPly })
  if (!prep?.ok) throw new Error(`prepare rejected: ${prep ? 'not ok' : 'api unreachable'}`)
  return await placeStakeOnchain({
    marketId: prep.marketId,
    marketAddress: prep.marketAddress,
    outcome,
    stakeWei,
  })
}

/**
 * Serverless wallet fill: the browser is the oracle, so it creates the market
 * itself (no /prepare round-trip) before signing placeBet with the wallet's own
 * stake. The market id is derived exactly like the server derives it.
 */
export async function placeViaWalletOracle(req: ChainTradeRequest, outcome: number, stakeWei: bigint): Promise<string | null> {
  const marketId = deriveMarketId(req.gameId, req.openedAtPly, req.claim)
  return await placeBetWithCreate(marketId, outcome, stakeWei)
}