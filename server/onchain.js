import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  stringToBytes,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

// Every paper bet in the UI is mirrored here: one binary vault market per
// claim instance, settled by this server acting as the vault's oracle.
// 'sim' runs the contract's semantics over an in-memory ledger so the demo
// works with zero RPC; 'live' writes real state to ParimutuelMarket.
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ABI = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'shared', 'abi.json'), 'utf8'))

const YES = 1
const NO = 2
const MASK64 = (1n << 64n) - 1n
// The vault refuses resolution before bettingEndsAt, and the sim ledger mirrors
// that gate, so a bet stays open one window after the ply already decided it.
const BETTING_WINDOW_S = 60
// Poll resolve for at most this long before refunding the pool via cancelMarket.
const SETTLE_CAP_MS = 90_000
// Last horizon bucket starts at ply 11, so its uninsured backstop is ply 10.
const HORIZON_BACKSTOP = 10
const SETTLE_POLL_MS = 2_000

const STAKE_WEI = BigInt(process.env.STAKE_WEI || '1000000000000000')
const MARKET_ADDRESS = process.env.MARKET_ADDRESS || null
const RPC_URL = process.env.MONAD_RPC_URL || null

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nowS = () => Math.floor(Date.now() / 1000)
const revert = (why) => { throw new Error(`revert: ${why}`) }

/** The custodial account. Sim mode mints one ephemeral key per process. */
function account() {
  if (mode === 'live') return player
  if (!simAccount) {
    const key = keccak256(stringToBytes(`gambit-sim:${Date.now()}:${Math.random()}`))
    simAccount = privateKeyToAccount(key)
  }
  return simAccount.address
}

/* ------------------------------------------------------------------ */
/* id derivation                                                       */
/* ------------------------------------------------------------------ */

export function claimKeyOf(claim) {
  if (claim.kind === 'capture') return `capture:${claim.want ? 'yes' : 'no'}`
  if (claim.kind === 'piece') return `piece:${claim.color}:${claim.want}`
  return `horizon:${claim.from}:${claim.to === null ? 'inf' : claim.to}`
}

/** Masked to 64 bits so uint256 ids stay cheap to index and print. */
export function deriveMarketId(gameId, openedAtPly, claim) {
  const h = keccak256(stringToBytes(`${gameId}|${openedAtPly}|${claimKeyOf(claim)}`))
  return (BigInt(h) & MASK64).toString(10)
}

/* ------------------------------------------------------------------ */
/* shared state                                                        */
/* ------------------------------------------------------------------ */

let mode = 'sim'
let publicClient = null
let walletClient = null
let player = null
let simAccount = null
let chainId = null
let stale = false
let bootTried = false
let walletBalance = 0n

const log = [] // ring buffer of { ts, kind, marketId, detail, txHash }
const markets = new Map() // marketId -> mirrored position + on-chain state

function pushLog(kind, marketId, detail, txHash = null) {
  log.push({ ts: Date.now(), kind, marketId, detail, txHash })
  if (log.length > 200) log.shift()
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

/**
 * Live wiring is lazy and all-or-nothing: a half-configured CHAIN_MODE=live
 * would drift the ledger against the vault, so any missing piece falls back to
 * sim with one log line. Keys and URLs come only from env (see .env.example).
 */
async function boot() {
  if (bootTried) return mode === 'live'
  bootTried = true
  const key = process.env.ORACLE_PRIVATE_KEY
  if (process.env.CHAIN_MODE !== 'live' || !RPC_URL || !key || !MARKET_ADDRESS) {
    if (process.env.CHAIN_MODE === 'live') {
      console.log('[onchain] CHAIN_MODE=live but RPC URL / privkey / market address missing - running sim')
    }
    return false
  }
  try {
    const account = privateKeyToAccount(/^0x/i.test(key) ? key : '0x' + key)
    publicClient = createPublicClient({ transport: http(RPC_URL) })
    chainId = await publicClient.getChainId()
    const chain = defineChain({
      id: chainId,
      name: 'gambit',
      nativeCurrency: { name: 'Monad', symbol: 'MON', decimals: 18 },
      rpcUrls: { default: { http: [RPC_URL] } },
    })
    walletClient = createWalletClient({ account, chain, transport: http(RPC_URL) })
    player = walletClient.account.address
    mode = 'live'
    console.log(`[onchain] live on chain ${chainId} vault ${MARKET_ADDRESS} oracle ${player}`)
  } catch (err) {
    console.log(`[onchain] chain unreachable (${String(err.message || err)}) - running sim`)
  }
  return mode === 'live'
}

export async function init() {
  return boot()
}

/* ------------------------------------------------------------------ */
/* sim ledger - contract semantics in memory                           */
/* ------------------------------------------------------------------ */

const sim = {
  // Generous demo float; stakes flow back out through claimReward.
  balance: 250_000n * 10n ** 15n,
  markets: new Map(), // marketId -> { state, bettingEndsAt, yesTotal, noTotal, winningOutcome, bets }
}
let txNonce = 0

const simMarketOf = (id) => sim.markets.get(id)

function simSave(id, m) {
  if (!m.bets) m.bets = new Map()
  sim.markets.set(id, m)
}

function simFreshMarket(id) {
  const m = { state: 0, bettingEndsAt: 0n, yesTotal: 0n, noTotal: 0n, winningOutcome: 0, bets: new Map() }
  sim.markets.set(id, m)
  return m
}

function simBetOf(m) {
  // Ledger keys are lowercased so custodial, lower- and mixed-case wallet
  // addresses all land on one bucket per bettor.
  const me = account().toLowerCase()
  if (!m.bets.has(me)) m.bets.set(me, { yesStake: 0n, noStake: 0n, claimed: false })
  return m.bets.get(me)
}

/** Fake receipt: the hash only has to look like one on the wire. */
const simHash = (label) => keccak256(stringToBytes(`sim:${label}:${Date.now()}:${txNonce++}`))

/** getClaimable() verbatim, so sim payouts match the chain to the wei. */
function simGetClaimable(id, who = account()) {
  const m = simMarketOf(id)
  const b = m && m.bets.get(String(who).toLowerCase())
  if (!b || b.claimed) return 0n
  if (m.state === 2) return b.yesStake + b.noStake
  if (m.state !== 1) return 0n
  const total = m.yesTotal + m.noTotal
  if (m.winningOutcome === YES) {
    return b.yesStake === 0n ? 0n : (b.yesStake * total) / m.yesTotal
  }
  return b.noStake === 0n ? 0n : (b.noStake * total) / m.noTotal
}

/* ------------------------------------------------------------------ */
/* live helpers                                                        */
/* ------------------------------------------------------------------ */

/**
 * Every live call funnels through here so a dead RPC flags the feed stale
 * instead of throwing out through the SSE handlers.
 */
async function guard(fn, label) {
  try {
    const out = await fn()
    stale = false
    return out
  } catch (err) {
    stale = true
    pushLog('error', '', `${label}: ${String(err.message || err)}`)
    throw err
  }
}

const readMarket = (id) =>
  guard(() => publicClient.readContract({ address: MARKET_ADDRESS, abi: ABI, functionName: 'getMarket', args: [id] }), 'getMarket')

const readClaimable = (id) =>
  guard(() => publicClient.readContract({ address: MARKET_ADDRESS, abi: ABI, functionName: 'getClaimable', args: [id, player] }), 'getClaimable')

const write = (functionName, args, value, label) => {
  const call = { address: MARKET_ADDRESS, abi: ABI, functionName, args }
  if (value !== undefined) call.value = value
  return guard(() => walletClient.writeContract(call), label || functionName)
}

/** Contract state: 0 Open, 1 Resolved, 2 Cancelled; bettingEndsAt 0 = absent. */
async function ensureOpenAndBet(id, outcome) {
  const [state, , , , ends] = await readMarket(id)
  if (ends === 0n) {
    await write('createMarket', [id, BigInt(nowS() + BETTING_WINDOW_S)], undefined, 'createMarket')
    // placeBet simulates against a head that may not include the create yet —
    // an absent market reads as bettingEndsAt 0, which placeBet reports as
    // BettingStillOpen. Public RPCs are replicated and a lagging replica also
    // answers eth_call with the stale view, so both the wait and the retry
    // below exist for the same reason: the chain is fine, the read lags.
    for (let i = 0; i < 40; ++i) {
      const [, , , , visible] = await readMarket(id)
      if (visible !== 0n) break
      await sleep(250)
    }
  } else if (state !== 0) {
    throw new Error('market already closed on chain')
  }
  for (let attempt = 0; ; ++attempt) {
    try {
      return await write('placeBet', [id, outcome], STAKE_WEI)
    } catch (err) {
      // 0xc0bb38b2 = BettingStillOpen, which a lagging replica reports for a
      // market the create has not reached yet (or that expired — the wait
      // caps below make the second case rare). Retry briefly, then rethrow.
      if (attempt >= 5 || !String(err?.message).includes('0xc0bb38b2')) throw err
      pushLog('error', id.toString(), `placeBet raced a lagging RPC replica, retrying (${attempt + 1})`)
      await sleep(1000 * (attempt + 1))
    }
  }
}

/**
 * resolveMarket is gated on bettingEndsAt, and the ply that decided the claim
 * usually lands inside the window. Retrying the revert is the cheap fix; past
 * the cap we refund via cancelMarket rather than leave a market wedged open.
 */
async function resolveOnChain(id, outcome) {
  const startedAt = Date.now()
  for (;;) {
    const [state, , , , ends] = await readMarket(id)
    if (state !== 0) return state
    if (nowS() >= Number(ends)) {
      await write('resolveMarket', [id, outcome], undefined, 'resolveMarket')
      return 1
    }
    if (Date.now() - startedAt > SETTLE_CAP_MS) {
      await write('cancelMarket', [id], undefined, 'cancelMarket')
      pushLog('cancel', id.toString(), 'settlement window expired, pool refunded')
      return 2
    }
    await sleep(Math.min(SETTLE_POLL_MS, Math.max(250, (Number(ends) - nowS()) * 1000)))
  }
}

/* ------------------------------------------------------------------ */
/* bettor stakes                                                       */
/* ------------------------------------------------------------------ */

/**
 * claimReward pays msg.sender, so a MetaMask bet is only collectable by the
 * wallet that signed placeBet - the oracle can never sweep it. That makes the
 * (marketId, bettor) pair server-tracked bookkeeping: /state needs it to tell
 * a wallet which of its markets still owe it money. Agents surface their
 * address on prepare/place payloads; the custodial book is filled by place().
 */
const stakes = new Map() // marketId -> Map(lowerAddr -> { outcome, stakeWei, claimed })
const bettorMarkets = new Map() // lowerAddr -> Set(marketId)

const isAddress = (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v)

function recordStake(marketId, address, outcome = null, stakeWei = 0n, claimed = false) {
  if (!isAddress(address)) return
  const addr = address.toLowerCase()
  let per = stakes.get(marketId)
  if (!per) {
    per = new Map()
    stakes.set(marketId, per)
  }
  const rec = per.get(addr) || { outcome: null, stakeWei: 0n, claimed: false }
  if (outcome === YES || outcome === NO) rec.outcome = outcome
  rec.stakeWei += stakeWei
  rec.claimed = rec.claimed || claimed
  per.set(addr, rec)
  let ids = bettorMarkets.get(addr)
  if (!ids) {
    ids = new Set()
    bettorMarkets.set(addr, ids)
  }
  ids.add(marketId)
}

const settlePlyOf = (claim, openedAtPly) => {
  if (!claim || claim.kind === 'capture') return (openedAtPly || 0) + 1
  if (claim.kind === 'piece') return (openedAtPly || 0) + 1
  // horizon bets settle on the check they name, else at the bucket backstop
  return (openedAtPly || 0) + (claim.to ?? HORIZON_BACKSTOP)
}

/* ------------------------------------------------------------------ */
/* prepare - idempotent createMarket                                   */
/* ------------------------------------------------------------------ */

/**
 * The wallet signs placeBet itself, so the market must already exist on chain
 * before the frontend pops MetaMask. Oracle-only, so the server opens it: a
 * read of bettingEndsAt !== 0 is the idempotency probe, and the mirror row it
 * registers is what settlement uses to resolve the market for wallet bettors.
 */
async function createMarketLive(marketId) {
  const id = BigInt(marketId)
  const target = BigInt(nowS() + BETTING_WINDOW_S)
  let [, , , , ends] = await readMarket(id)
  if (ends !== 0n) return Number(ends) // reuse: an existing market may not be re-created

  await write('createMarket', [id, target], undefined, 'createMarket')
  // guard() resolves on the tx hash, not the receipt; keep reading until the
  // chain says the market is there so a wallet bet cannot race the oracle.
  const deadline = Date.now() + 30_000
  for (;;) {
    try {
      [, , , , ends] = await readMarket(id)
      if (ends !== 0n) return Number(ends)
    } catch { /* transient RPC error - keep polling */ }
    if (Date.now() > deadline) throw new Error('createMarket receipt not observed in time')
    await sleep(1_000)
  }
}

function createMarketSim(marketId) {
  const target = nowS() + BETTING_WINDOW_S
  const m = simMarketOf(marketId) || simFreshMarket(marketId)
  if (m.bettingEndsAt === 0n) {
    if (m.state !== 0) revert('MarketNotOpen')
    m.bettingEndsAt = BigInt(target)
    simSave(marketId, m)
    pushLog('create', marketId, 'prepare createMarket', simHash(`create:${marketId}`))
    return target
  }
  if (m.state !== 0) throw new Error('market already closed on chain')
  // Never report a window the chain cannot honour: a wallet bet placed after
  // the real end reverts, whatever this endpoint promises.
  return Math.max(Number(m.bettingEndsAt), target)
}

function mirrorMarket(marketId, { gameId, claim, openedAtPly, settlesAtPly }) {
  let m = markets.get(marketId)
  if (!m) {
    m = {
      marketId,
      gameId,
      claim,
      side: 'wallet',
      outcome: null,
      shares: 0,
      avgPrice: 0,
      openedAtPly,
      settlesAtPly: settlesAtPly || settlePlyOf(claim, openedAtPly),
      state: 'open',
      won: false,
      collected: 0n,
      reason: '',
    }
    markets.set(marketId, m)
  } else if (settlesAtPly && !m.settlesAtPly) {
    m.settlesAtPly = settlesAtPly
  }
  return m
}

/** normalizeClaim-like gate so prepare cannot mint a market for a bad claim. */
export function isValidClaim(claim) {
  if (!claim || typeof claim !== 'object' || !claim.kind) return false
  if (claim.kind === 'capture') return typeof claim.want === 'boolean'
  if (claim.kind === 'piece') {
    return (claim.color === 'w' || claim.color === 'b') && typeof claim.want === 'string' && claim.want.length > 0
  }
  if (claim.kind === 'horizon') {
    const from = Number(claim.from)
    if (!(from >= 1)) return false
    return claim.to === null || (Number(claim.to) >= from)
  }
  return false
}

/**
 * Ensure a market exists for one claim instance. Accepts `prepare(cid, {...})`
 * or `prepare({...})`; `player` (when given) links a wallet bettor's address
 * to the market so /api/onchain/state?player= can report claimables back.
 */
export async function prepare(...args) {
  const payload = args.find((a) => a && typeof a === 'object') || {}
  const { gameId, claim, openedAtPly, settlesAtPly, player } = payload
  if (!gameId || !isValidClaim(claim)) {
    return { ok: false, error: 'gameId and a valid claim (capture/piece/horizon) are required', malformed: true }
  }
  await init()
  const opened = Number(openedAtPly) || 0
  const marketId = deriveMarketId(String(gameId), opened, claim)
  try {
    const bettingEndsAt = mode === 'live' ? await createMarketLive(marketId) : createMarketSim(marketId)
    mirrorMarket(marketId, { gameId, claim, openedAtPly: opened, settlesAtPly: Number(settlesAtPly) || 0 })
    if (isAddress(player)) recordStake(marketId, player)
    pushLog('prepare', marketId, `market ready, window closes at ${bettingEndsAt}`)
    return {
      ok: true,
      marketId,
      mode,
      bettingEndsAt,
      marketAddress: mode === 'live' ? MARKET_ADDRESS : null,
    }
  } catch (err) {
    return { ok: false, error: String(err.message || err), unavailable: stale && mode === 'live' }
  }
}

/**
 * Decimal marketIds where `address` holds stake it can still claim itself.
 * getClaimable(marketId, bettor) already folds in resolved/cancelled state,
 * the winning side and the claimed flag, so it is the single source of truth.
 */
export async function claimableFor(address) {
  await init()
  const ids = isAddress(address) && bettorMarkets.get(address.toLowerCase())
  if (!ids || ids.size === 0) return []
  const out = []
  for (const marketId of ids) {
    const m = markets.get(marketId)
    if (!m || m.state === 'open') continue
    try {
      if (mode === 'live') {
        const value = await guard(
          () => publicClient.readContract({ address: MARKET_ADDRESS, abi: ABI, functionName: 'getClaimable', args: [BigInt(marketId), address] }),
          'getClaimable',
        )
        if (value > 0n) out.push(marketId)
      } else if (simGetClaimable(marketId, address) > 0n) {
        out.push(marketId)
      }
    } catch { /* one dead read must not blank the whole list */ }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* place                                                               */
/* ------------------------------------------------------------------ */

/**
 * Mirror one paper fill. 'sell' on an outcome is just a bet on its complement,
 * so it lands in the NO pool of the same binary market.
 */
export async function place({ gameId, claim, side, shares, openedAtPly, settlesAtPly, avgPrice }) {
  await init()
  const marketId = deriveMarketId(gameId, openedAtPly, claim)
  const id = BigInt(marketId)
  const outcome = side === 'buy' ? YES : NO
  try {
    let txHash
    if (mode === 'live') {
      txHash = await ensureOpenAndBet(id, outcome)
      walletBalance = await guard(() => publicClient.getBalance({ address: player }), 'getBalance')
    } else {
      const m = simMarketOf(marketId) || simFreshMarket(marketId)
      if (m.bettingEndsAt === 0n) {
        if (m.state !== 0) revert('MarketNotOpen')
        m.bettingEndsAt = BigInt(nowS() + BETTING_WINDOW_S)
        simSave(marketId, m)
        pushLog('create', marketId, 'lazy createMarket', simHash(`create:${marketId}`))
      } else if (m.state !== 0) {
        revert('MarketNotOpen')
      }
      if (STAKE_WEI === 0n) revert('InvalidAmount')
      if (BigInt(nowS()) >= m.bettingEndsAt) revert('BettingStillOpen')
      simBetOf(m)[outcome === YES ? 'yesStake' : 'noStake'] += STAKE_WEI
      if (outcome === YES) m.yesTotal += STAKE_WEI
      else m.noTotal += STAKE_WEI
      sim.balance -= STAKE_WEI
      simSave(marketId, m)
      txHash = simHash(`bet:${marketId}`)
    }
    markets.set(marketId, {
      marketId,
      gameId,
      claim,
      side,
      outcome,
      shares,
      avgPrice,
      openedAtPly,
      settlesAtPly,
      state: 'open',
      won: false,
      collected: 0n,
      reason: '',
    })
    recordStake(marketId, account(), outcome, STAKE_WEI)
    pushLog('bet', marketId, `${side} ${shares} @ ${avgPrice}c on ${claimKeyOf(claim)}`, txHash || null)
    return {
      ok: true,
      mode,
      marketId,
      player: account(),
      txHash: txHash || null,
      stakeWei: STAKE_WEI.toString(),
    }
  } catch (err) {
    return { ok: false, error: String(err.message || err), unavailable: stale && mode === 'live' }
  }
}

/* ------------------------------------------------------------------ */
/* settle / cancel                                                     */
/* ------------------------------------------------------------------ */

/**
 * Settle one mirrored market. `outcomeWon` is the claim's truth value; the
 * market is always about the claim, so the winning pool is YES when true and
 * NO when false, whichever side the player sat on.
 */
export async function settleMarket(marketId, outcomeWon, reason, atPly) {
  const m = markets.get(marketId)
  if (!m || m.state !== 'open') return null
  const id = BigInt(marketId)
  const winning = outcomeWon ? YES : NO
  const won = m.outcome === winning
  // An empty winning pool is the contract telling the oracle to refund the
  // market instead of resolving it, so both go through cancelMarket.
  const cancelWith = async (detail) => {
    await cancelMarket(marketId, detail)
    return { marketId, cancelled: true }
  }
  try {
    if (mode === 'live') {
      let finalState
      try {
        finalState = await resolveOnChain(id, winning)
      } catch (err) {
        if (!/WinningPoolEmpty/i.test(String(err.message || err))) throw err
        return await cancelWith(`${winning === YES ? 'YES' : 'NO'} pool empty, refunded`)
      }
      if (finalState === 2) {
        return await cancelWith('settlement window expired, pool refunded')
      }
    } else {
      const ledger = simMarketOf(marketId)
      if (!ledger || ledger.state !== 0) return null
      // The sim mirrors the same gate; rather than fake a 60s sleep we close
      // the window so the resolve fires on the ply that actually decided it.
      ledger.bettingEndsAt = BigInt(nowS())
      const pool = winning === YES ? ledger.yesTotal : ledger.noTotal
      if (pool === 0n) return await cancelWith(`${winning === YES ? 'YES' : 'NO'} pool empty, refunded`)
      ledger.state = 1
      ledger.winningOutcome = winning
      simSave(marketId, ledger)
    }
    m.state = 'resolved'
    m.winningOutcome = winning
    m.won = won
    m.reason = reason
    m.atPly = atPly
    pushLog('resolve', marketId, `${winning === YES ? 'YES' : 'NO'} wins - ${reason}`)
    const claimResult = await collect(marketId)
    return {
      marketId,
      won,
      reason,
      atPly,
      collectedWei: claimResult.claimedWei,
      txHash: claimResult.txHash,
    }
  } catch (err) {
    return { marketId, error: String(err.message || err) }
  }
}

/**
 * Pull payments: nothing is paid until the custodial account claims. Sharing
 * this keeps auto-claim after resolve and the force-collect endpoint identical.
 */
async function collect(marketId) {
  const m = markets.get(marketId)
  const id = BigInt(marketId)
  let claimed = 0n
  let txHash = null
  try {
    if (mode === 'live') {
      claimed = await readClaimable(id)
      if (claimed === 0n) return { claimedWei: '0', txHash: null }
      txHash = await write('claimReward', [id], undefined, 'claimReward')
      walletBalance = await guard(() => publicClient.getBalance({ address: player }), 'getBalance')
    } else {
      claimed = simGetClaimable(marketId)
      if (claimed === 0n) return { claimedWei: '0', txHash: null }
      simBetOf(simMarketOf(marketId)).claimed = true
      sim.balance += claimed
      txHash = simHash(`claim:${marketId}`)
    }
    m.collected += claimed
    recordStake(marketId, account(), null, 0n, true)
    pushLog('claim', marketId, `collected ${claimed} wei`, txHash)
  } catch (err) {
    pushLog('error', marketId, String(err.message || err))
    return { claimedWei: '0', txHash: null, error: String(err.message || err) }
  }
  return { claimedWei: claimed.toString(), txHash }
}

/** Refund an unresolved market: the stream ended before its settle ply. */
export async function cancelMarket(marketId, detail = 'stream ended') {
  const m = markets.get(marketId)
  if (!m || m.state !== 'open') return null
  try {
    if (mode === 'live') {
      const [state] = await readMarket(BigInt(marketId))
      if (state === 0) await write('cancelMarket', [BigInt(marketId)], undefined, 'cancelMarket')
    } else {
      const ledger = simMarketOf(marketId)
      if (ledger && ledger.state === 0) ledger.state = 2
      if (ledger) simSave(marketId, ledger)
    }
    m.state = 'cancelled'
    m.reason = detail
    pushLog('cancel', marketId, detail, mode === 'live' ? null : simHash(`cancel:${marketId}`))
  } catch (err) {
    pushLog('error', marketId, String(err.message || err))
  }
  return { marketId, state: m.state }
}

/** Cancel every still-open mirror for a game (demo replay ended). */
export async function cancelGame(gameId, detail) {
  for (const m of positionsFor(gameId)) await cancelMarket(m.marketId, detail)
}

/* ------------------------------------------------------------------ */
/* queries + force-collect                                             */
/* ------------------------------------------------------------------ */

export function positionsFor(gameId) {
  return [...markets.values()].filter((m) => m.gameId === gameId && m.state === 'open')
}

export function logEntries() {
  return log
}

/** Whatever the custodial account can still collect, on demand. */
export async function forceClaim() {
  await init()
  let total = 0n
  let txHash = null
  const errors = []
  for (const marketId of markets.keys()) {
    const m = markets.get(marketId)
    if (m.state === 'open') continue
    const result = await collect(marketId)
    if (result.error) {
      errors.push(result.error)
      continue
    }
    if (result.claimedWei !== '0') {
      total += BigInt(result.claimedWei)
      txHash = result.txHash || txHash
    }
  }
  if (errors.length === 0) return { ok: true, claimedWei: total.toString(), txHash: txHash || null, mode }
  return { ok: false, claimedWei: total.toString(), txHash: txHash || null, mode, error: errors[0] }
}

/* ------------------------------------------------------------------ */
/* /api/onchain/state payload                                          */
/* ------------------------------------------------------------------ */

export async function state() {
  await init()
  const list = [...markets.values()]
  const balance = mode === 'live'
    ? (stale ? walletBalance : await guard(() => publicClient.getBalance({ address: player }), 'getBalance').catch(() => walletBalance))
    : sim.balance
  return {
    mode,
    // 'enabled' means the mirror is wired up and answering, sim included: the
    // OnchainBar renders the 'sim' label, so sim mode must not hide the strip.
    enabled: true,
    chainId: mode === 'live' ? chainId : null,
    address: account(),
    balanceWei: balance.toString(),
    marketAddress: mode === 'live' ? MARKET_ADDRESS : null,
    log,
    open: list.filter((m) => m.state === 'open').length,
    settled: list.filter((m) => m.state === 'resolved').length,
    won: list.filter((m) => m.state === 'resolved' && m.won).length,
    collectedWei: list.reduce((a, m) => a + m.collected, 0n).toString(),
    stale: mode === 'live' && stale,
  }
}