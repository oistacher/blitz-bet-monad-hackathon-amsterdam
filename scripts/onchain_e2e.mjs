/**
 * End-to-end check for the on-chain mirror, sim mode only (no RPC needed).
 *
 *   node scripts/onchain_e2e.mjs
 *
 * Spins up the real server on a random port, then:
 *   1. /api/health + /api/onchain/state report sim, enabled
 *   2. a capture claim borrowed via /api/onchain/place gets a marketId
 *   3. the demo SSE stream replays and the server logs 'bet' rows for it
 *   4. /api/onchain/claim returns a claimedWei total
 *   5. server/settle.js resolve() is unit-driven against synthetic PlayedMove
 *      cases (capture yes/no, horizon bucket edges) mirroring the frontend
 *      settlement expectations
 */

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let failures = 0
function check(name, cond, detail = '') {
  const mark = cond ? 'PASS' : 'FAIL'
  if (!cond) failures += 1
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ''}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startServer() {
  const port = 20000 + Math.floor(Math.random() * 30000)
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DEMO_TICK_MS: '60', ONCHAIN_API: '1', FORCE_COLOR: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  const base = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 15_000
  for (;;) {
    try {
      const res = await fetch(`${base}/api/health`)
      if (res.ok) return { child, base, out }
    } catch { /* not up yet */ }
    if (Date.now() > deadline) {
      console.error(out)
      throw new Error('server never came up')
    }
    await sleep(100)
  }
}

const j = async (res) => { try { return await res.json() } catch { return null } }

/** Unfunded probe address for the per-player claimable query. */
const PLAYER = '0x000000000000000000000000000000000000dEaD'

/* ------------------------------------------------------------------ */

const { child, base } = await startServer()
try {
  /* 1. health + state */
  const health = await j(await fetch(`${base}/api/health`))
  check('health ok', health?.ok === true)

  const state0 = await j(await fetch(`${base}/api/onchain/state`))
  check('state reports sim', state0?.mode === 'sim', `mode=${state0?.mode}`)
  check('state enabled', state0?.enabled === true, `enabled=${state0?.enabled}`)
  check('state has custodial address', typeof state0?.address === 'string' && state0.address.startsWith('0x'))

  /* 2. place a capture claim, side buy */
  const before = await j(await fetch(`${base}/api/onchain/state`))
  const place = await j(await fetch(`${base}/api/onchain/place`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gameId: 'e2e-game',
      claim: { kind: 'capture', want: true },
      side: 'buy',
      shares: 100,
      openedAtPly: 3,
      settlesAtPly: 4,
      avgPrice: 12.5,
    }),
  }))
  check('place ok', place?.ok === true, `error=${place?.error ?? ''}`)
  check('place returns marketId', typeof place?.marketId === 'string' && place.marketId.length > 0)
  const after = await j(await fetch(`${base}/api/onchain/state`))
  check(
    'state log gains a bet row',
    (after?.log ?? []).length > (before?.log ?? []).length &&
      (after?.log ?? []).some((e) => e.kind === 'bet' && e.marketId === place?.marketId),
  )
  check('open count is 1', after?.open === 1, `open=${after?.open}`)

  /* 2b. prepare: the wallet pre-flight, same marketId derivation as /place */
  const prepare = await j(await fetch(`${base}/api/onchain/prepare`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gameId: 'e2e-prepare',
      claim: { kind: 'capture', want: true },
      openedAtPly: 7,
      player: PLAYER,
    }),
  }))
  check('prepare ok', prepare?.ok === true, `error=${prepare?.error ?? ''}`)
  check(
    'prepare marketId is decimal uint64',
    typeof prepare?.marketId === 'string' && /^\d+$/.test(prepare.marketId) && BigInt(prepare.marketId) < (1n << 64n),
    `marketId=${prepare?.marketId}`,
  )
  check(
    'prepare window opens >55s out',
    Number.isFinite(prepare?.bettingEndsAt) && prepare.bettingEndsAt > Math.floor(Date.now() / 1000) + 55,
    `bettingEndsAt=${prepare?.bettingEndsAt}`,
  )
  check('prepare reports mode', prepare?.mode === 'sim', `mode=${prepare?.mode}`)
  check('sim prepare has no market address', prepare?.marketAddress === null, `${prepare?.marketAddress}`)
  const prepareRepeat = await j(await fetch(`${base}/api/onchain/prepare`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ gameId: 'e2e-prepare', claim: { kind: 'capture', want: true }, openedAtPly: 7 }),
  }))
  check('prepare is idempotent', prepareRepeat?.ok === true && prepareRepeat?.marketId === prepare.marketId)
  const prepareBad = await fetch(`${base}/api/onchain/prepare`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ claim: { kind: 'capture', want: true } }),
  })
  check('prepare rejects malformed payloads', prepareBad.status === 400, `status=${prepareBad.status}`)

  /* 2c. state?player= reports the per-player claimable list */
  const statePlayer = await j(await fetch(`${base}/api/onchain/state?player=${PLAYER}`))
  check(
    'state?player gains claimableFor array',
    Array.isArray(statePlayer?.claimableFor),
    `claimableFor=${JSON.stringify(statePlayer?.claimableFor)}`,
  )
  check(
    'unfunded player has no claimables',
    (statePlayer?.claimableFor ?? ['x']).length === 0,
    JSON.stringify(statePlayer?.claimableFor),
  )
  const stateNoPlayer = await j(await fetch(`${base}/api/onchain/state`))
  check('state without player omits claimableFor', stateNoPlayer?.claimableFor === undefined)

  /* 3. demo stream: a real replay settles a bet placed on that game */
  const demoId = await fetch(`${base}/api/lobby`)
    .then(j)
    .then((l) => l?.demo?.[0]?.id)
  check('lobby has a demo game', Boolean(demoId), `id=${demoId}`)

  const kindsFor = async () => {
    const st = await j(await fetch(`${base}/api/onchain/state`))
    return (st?.log ?? []).map((e) => e.kind)
  }
  // Two bets on the replay: ply 1 (e4) is quiet, ply 4 (exf4) is a capture, so
  // the loser refunds through cancelMarket and the winner resolves + auto-claims.
  const demoBet = async (openedAtPly) => j(await fetch(`${base}/api/onchain/place`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      gameId: demoId,
      claim: { kind: 'capture', want: true },
      side: 'buy',
      shares: 100,
      openedAtPly,
      settlesAtPly: openedAtPly + 1,
      avgPrice: 12.5,
    }),
  }))
  const losingPlace = await demoBet(0)
  const winningPlace = await demoBet(3)
  check('losing demo bet placed', losingPlace?.ok === true, `error=${losingPlace?.error ?? ''}`)
  check('winning demo bet placed', winningPlace?.ok === true, `error=${winningPlace?.error ?? ''}`)

  const res = await fetch(`${base}/api/stream/demo/${demoId}`)
  check('demo stream is SSE', (res.headers.get('content-type') || '').includes('text/event-stream'))
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let positionFrames = 0
  let kinds = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    positionFrames = Math.max(positionFrames, buf.split('event: position').length - 1)
    kinds = await kindsFor()
    if (positionFrames >= 3 && kinds.includes('resolve')) break
    if (buf.includes('event: end')) break
  }
  await reader.cancel().catch(() => {})
  check('stream delivered position frames', positionFrames >= 3, `frames=${positionFrames}`)
  check('server logged the demo bet row', kinds.includes('bet'), `kinds=${kinds.join(',')}`)
  check(
    'stream-settled the demo bet',
    kinds.includes('resolve'),
    `kinds=${kinds.join(',')}`,
  )
  const streamState = await j(await fetch(`${base}/api/onchain/state`))
  check(
    'won bet auto-claimed into the balance',
    BigInt(streamState?.collectedWei ?? '0') > 0n && kinds.includes('claim'),
    `collectedWei=${streamState?.collectedWei}`,
  )
  check(
    'losing lone bet refunded via cancel, not wedged open',
    kinds.includes('cancel'),
    `kinds=${kinds.join(',')}`,
  )

  /* 4. claim endpoint answers */
  const claim = await j(await fetch(`${base}/api/onchain/claim`, { method: 'POST' }))
  check('claim ok', claim?.ok === true, `error=${claim?.error ?? ''}`)
  check('claim returns amount', typeof claim?.claimedWei === 'string' && /^\d+$/.test(claim.claimedWei), `claimedWei=${claim?.claimedWei}`)

  /* 5. unit-drive settle.resolve() end to end */
  const { resolve } = await import(path.join(ROOT, 'server/settle.js'))
  const base00 = { ply: 0, san: '', piece: 'p', color: 'w', captured: false, check: false }
  const mk = (over) => ({ ...base00, ...over })
  const cap = (want, captured, ply) =>
    resolve({ claim: { kind: 'capture', want }, side: 'buy', openedAtPly: ply - 1, settlesAtPly: ply }, [
      mk({ ply, captured, san: captured ? 'Bxf7' : 'Nf3', piece: 'b' }),
    ])

  const capWin = cap(true, true, 4)
  check('capture buy wins on a capture', capWin?.outcomeWon === true && capWin?.won === true, JSON.stringify(capWin))
  const capLose = cap(true, false, 4)
  check('capture buy loses on a quiet move', capLose?.outcomeWon === false && capLose?.won === false)
  const capSell = resolve(
    { claim: { kind: 'capture', want: true }, side: 'sell', openedAtPly: 3, settlesAtPly: 4 },
    [mk({ ply: 4, captured: false, piece: 'n', san: 'Nf3' })],
  )
  check('capture sell wins when no capture', capSell?.won === true, JSON.stringify(capSell))
  check(
    'capture unresolved while the ply is missing',
    resolve({ claim: { kind: 'capture', want: true }, side: 'buy', openedAtPly: 3, settlesAtPly: 4 }, [mk({ ply: 3 })]) === null,
  )

  const pieceWin = resolve(
    { claim: { kind: 'piece', want: 'n', color: 'b' }, side: 'buy', openedAtPly: 4, settlesAtPly: 6 },
    [mk({ ply: 6, piece: 'n', san: 'Nf6' })],
  )
  check('piece claim settles on the settle ply', pieceWin?.outcomeWon === true, JSON.stringify(pieceWin))
  const pieceEarly = resolve(
    { claim: { kind: 'piece', want: 'n', color: 'b' }, side: 'buy', openedAtPly: 4, settlesAtPly: 6 },
    [mk({ ply: 5, piece: 'n', san: 'Nf6' })],
  )
  check('piece claim stays open before its ply', pieceEarly === null)

  // horizon bucket edges: check at delta = from is in, at from-1 leaves it open,
  // a check just past `to` loses the bucket but still closes it.
  const hz = (bucket, moves) =>
    resolve({ claim: { kind: 'horizon', ...bucket }, side: 'buy', openedAtPly: 10, settlesAtPly: 20 }, moves)
  const chk = (ply) => mk({ ply, check: true, san: 'Qh4+', piece: 'q' })

  const edgeIn = hz({ from: 3, to: 5 }, [chk(13)])
  check('horizon delta==from wins the bucket', edgeIn?.outcomeWon === true, JSON.stringify(edgeIn))
  const edgeTop = hz({ from: 3, to: 5 }, [chk(15)])
  check('horizon delta==to still wins the bucket', edgeTop?.outcomeWon === true)
  const edgeOut = hz({ from: 3, to: 5 }, [chk(16)])
  check('horizon delta==to+1 closes the bucket as a loss', edgeOut?.outcomeWon === false)
  const edgeBelow = hz({ from: 3, to: 5 }, [chk(12)])
  check('horizon delta==from-1 is not this bucket', edgeBelow?.outcomeWon === false)
  const openBucket = resolve(
    { claim: { kind: 'horizon', from: 3, to: 5 }, side: 'buy', openedAtPly: 10, settlesAtPly: 20 },
    [mk({ ply: 15 })],
  )
  check('horizon stays open before the backstop', openBucket === null)
  const backstop = hz({ from: 3, to: null }, [mk({ ply: 20, piece: 'p', san: 'e4' })])
  check('open-ended horizon pays at the backstop with no check', backstop?.outcomeWon === true, JSON.stringify(backstop))
  const closedBackstop = hz({ from: 3, to: 5 }, [mk({ ply: 20, piece: 'p', san: 'e4' })])
  check('bounded horizon loses at the backstop with no check', closedBackstop?.outcomeWon === false)
} finally {
  child.kill('SIGKILL')
}

console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)