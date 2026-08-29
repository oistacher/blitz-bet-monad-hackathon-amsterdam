import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import express from 'express'
import { tvChannels, streamGame, LichessUnreachable } from './lichess.js'
import { loadDemoGame, demoGameList } from './demo.js'
import { MoveTracker, settleAll } from './settle.js'
import {
  place, prepare, claimableFor, settleMarket, cancelGame,
  init as onchainInit, state as onchainState, forceClaim, positionsFor,
} from './onchain.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PORT = Number(process.env.PORT || 8787)
const DEMO_TICK_MS = Number(process.env.DEMO_TICK_MS || 4200)

const app = express()
app.disable('x-powered-by')
// Only the on-chain routes take bodies; the SSE endpoints stay streaming-only.
app.use(express.json({ limit: '256kb' }))

/** Open an SSE response and return a writer plus a close hook. */
function sse(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders?.()
  const send = (type, payload) => {
    if (res.writableEnded) return
    res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`)
  }
  // Proxies drop idle connections; a comment frame every 15s keeps them open.
  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n')
  }, 15_000)
  const controller = new AbortController()
  req.on('close', () => {
    clearInterval(keepAlive)
    controller.abort()
  })
  return { send, signal: controller.signal, stop: () => clearInterval(keepAlive) }
}

app.get('/api/health', (_req, res) => res.json({ ok: true, port: PORT }))

/* ------------------------------------------------------------------ */
/* on-chain settlement                                                 */
/* ------------------------------------------------------------------ */

// One board per *connection*, not per game: two tabs replaying the same game
// would otherwise record each ply twice and settle markets against ghost moves.
let sessionSeq = 0
const trackers = new Map() // sessionKey -> { gameId, tracker }

function openSession(source, gameId, initialFen) {
  const key = `${source}#${++sessionSeq}`
  trackers.set(key, { gameId, tracker: new MoveTracker(initialFen) })
  return key
}

function dropSession(sessionKey, gameId, detail) {
  trackers.delete(sessionKey)
  // Another tab may still be following the same game; only refund its open
  // markets once that game has no session left to finish them.
  const stillWatched = [...trackers.values()].some((s) => s.gameId === gameId)
  if (stillWatched) return
  cancelGame(gameId, detail).catch(() => {})
}

/** Settle every mirrored market the ply that just went out can answer. */
async function onStreamMove(sessionKey, payload) {
  const session = trackers.get(sessionKey)
  if (!session) return
  const move = session.tracker.apply(payload)
  if (!move) return
  const open = positionsFor(session.gameId)
  if (open.length === 0) return
  const { settled } = settleAll(open, session.tracker.moves())
  for (const s of settled) {
    await settleMarket(s.position.marketId, s.outcomeWon, s.reason, s.atPly)
      .catch(() => {})
  }
}

/**
 * The lobby: live TV channels when lichess is reachable, bundled games always.
 * `liveError` is surfaced so the UI can say *why* it fell back to demo mode
 * rather than silently pretending offline replay is a live feed.
 */
app.get('/api/lobby', async (_req, res) => {
  const demo = demoGameList()
  try {
    const channels = await tvChannels()
    const live = Object.entries(channels)
      .filter(([, v]) => v && v.gameId)
      .map(([channel, v]) => ({
        id: v.gameId,
        channel,
        name: v.user?.name || 'Anonymous',
        title: v.user?.title || null,
        rating: v.rating ?? null,
        color: v.color || 'white',
      }))
    res.json({ live, demo, liveError: null })
  } catch (err) {
    const message = err instanceof LichessUnreachable
      ? `lichess.org unreachable — ${err.message}`
      : String(err.message || err)
    res.json({ live: [], demo, liveError: message })
  }
})

app.get('/api/stream/demo/:id', (req, res) => {
  const { send, signal } = sse(req, res)
  const { game, frames } = loadDemoGame(req.params.id)
  const first = frames[0]
  const sessionKey = openSession('demo', game.id, first.fen)

  send('game', {
    id: game.id,
    source: 'demo',
    name: game.name,
    event: game.event,
    speed: game.speed,
    white: game.white,
    black: game.black,
    fen: first.fen,
    lm: null,
    ply: 0,
    wc: first.wc,
    bc: first.bc,
    totalPlies: frames.length - 1,
  })

  let i = 0
  const timer = setInterval(() => {
    if (signal.aborted) return clearInterval(timer)
    i += 1
    if (i >= frames.length) {
      clearInterval(timer)
      dropSession(sessionKey, game.id, 'demo replay ended')
      send('end', { reason: 'replay finished' })
      return
    }
    const f = frames[i]
    send('position', { fen: f.fen, lm: f.lm, wc: f.wc, bc: f.bc, ply: f.ply, san: f.san })
    onStreamMove(sessionKey, { fen: f.fen, lm: f.lm, ply: f.ply, san: f.san }).catch(() => {})
  }, DEMO_TICK_MS)

  signal.addEventListener('abort', () => dropSession(sessionKey, game.id, 'client left the replay'))
})

app.get('/api/stream/game/:id', async (req, res) => {
  const { send, signal } = sse(req, res)
  const sessionKey = openSession('live', req.params.id, null)
  try {
    await streamGame(req.params.id, (ev) => {
      send(ev.type, ev.payload)
      if (ev.type === 'position') {
        onStreamMove(sessionKey, ev.payload).catch(() => {})
      } else if (ev.type === 'end') {
        dropSession(sessionKey, req.params.id, 'live stream ended')
      }
    }, signal)
  } catch (err) {
    dropSession(sessionKey, req.params.id, 'live stream error')
    send('error', { message: String(err.message || err), fallback: 'demo' })
    if (!res.writableEnded) res.end()
  }
})

/* ------------------------------------------------------------------ */
/* on-chain API (fallback only — OFF by default)                       */
/* ------------------------------------------------------------------ */

// The demo is serverless: the browser wallet is the oracle and signs every
// create/resolve/cancel itself. These routes are the old custodial fallback and
// are only mounted when ONCHAIN_API=1 is set explicitly — otherwise the server
// is feed-only and never reads a private key.
if (process.env.ONCHAIN_API === '1') {

app.post('/api/onchain/place', async (req, res) => {
  const { gameId, claim, side, shares, openedAtPly, settlesAtPly, avgPrice } = req.body || {}
  if (!gameId || !claim || !claim.kind || (side !== 'buy' && side !== 'sell') || !(Number(shares) > 0)) {
    return res.status(400).json({ ok: false, error: 'gameId, claim, side and a positive shares count are required' })
  }
  const result = await place({
    gameId: String(gameId),
    claim,
    side,
    shares: Number(shares),
    openedAtPly: Number(openedAtPly) || 0,
    settlesAtPly: Number(settlesAtPly) || Number(openedAtPly) + 1,
    avgPrice: Number(avgPrice) || 0,
  })
  if (!result.ok) return res.status(result.unavailable ? 503 : 500).json({ ok: false, error: result.error })
  res.json(result)
})

// The pre-flight half of wallet betting: the frontend calls this for a claim so
// the oracle-side createMarket is on chain before the wallet signs placeBet,
// and to learn the window it has to bet inside. No stake moves here.
app.post('/api/onchain/prepare', async (req, res) => {
  const { gameId, claim, openedAtPly, settlesAtPly, player } = req.body || {}
  const result = await prepare({
    gameId,
    claim,
    openedAtPly: Number(openedAtPly) || 0,
    settlesAtPly: Number(settlesAtPly) || 0,
    player: typeof player === 'string' ? player : null,
  })
  if (!result.ok) {
    return res.status(result.malformed ? 400 : result.unavailable ? 503 : 500)
      .json({ ok: false, error: result.error })
  }
  res.json(result)
})

// ?player=0x.. lists the markets that address can still claim for itself; the
// oracle never sweeps those, so the bar can offer the wallet a claim handler.
app.get('/api/onchain/state', async (req, res) => {
  const payload = await onchainState()
  const player = req.query.player
  if (typeof player === 'string' && player && player.length === 42) {
    // One dead chain read must not take the whole state payload down.
    payload.claimableFor = await claimableFor(player).catch(() => [])
  }
  res.json(payload)
})

// GET for curl / the E2E script; POST because the browser client claims via
// fetch with a method that does not cache.
const claimHandler = async (_req, res) => { res.json(await forceClaim()) }
app.get('/api/onchain/claim', claimHandler)
app.post('/api/onchain/claim', claimHandler)

} // end ONCHAIN_API gate

// Serve the production bundle when it exists; in dev, Vite serves the client.
const dist = path.join(ROOT, 'dist')
if (fs.existsSync(dist)) {
  app.use(express.static(dist))
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')))
}

app.listen(PORT, () => {
  // Warm the chain client so /api/onchain/state reports before the first bet —
  // only when the fallback on-chain API is explicitly enabled.
  if (process.env.ONCHAIN_API === '1') onchainInit().catch(() => {})
  console.log(`[api] http://localhost:${PORT}  (demo tick ${DEMO_TICK_MS}ms)`)
})
