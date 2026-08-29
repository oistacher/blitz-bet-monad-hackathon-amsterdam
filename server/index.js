import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import express from 'express'
import { tvChannels, gamesByIds, streamGame, LichessUnreachable } from './lichess.js'
import { loadDemoGame, demoGameList } from './demo.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PORT = Number(process.env.PORT || 8787)
const DEMO_TICK_MS = Number(process.env.DEMO_TICK_MS || 4200)

const app = express()
app.disable('x-powered-by')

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
    // Best effort second hop: fills in the opponent and the speed. A card with
    // one named player is still a usable card, so failure here is never fatal.
    const details = await gamesByIds(live.map((g) => g.id)).catch(() => new Map())
    for (const entry of live) {
      const d = details.get(entry.id)
      if (!d) continue
      entry.speed = d.speed
      entry.white = d.white
      entry.black = d.black
    }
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
      send('end', { reason: 'replay finished' })
      return
    }
    const f = frames[i]
    send('position', { fen: f.fen, lm: f.lm, wc: f.wc, bc: f.bc, ply: f.ply, san: f.san })
  }, DEMO_TICK_MS)

  signal.addEventListener('abort', () => clearInterval(timer))
})

app.get('/api/stream/game/:id', async (req, res) => {
  const { send, signal } = sse(req, res)
  try {
    await streamGame(req.params.id, (ev) => send(ev.type, ev.payload), signal)
  } catch (err) {
    send('error', { message: String(err.message || err), fallback: 'demo' })
    if (!res.writableEnded) res.end()
  }
})

// Serve the production bundle when it exists; in dev, Vite serves the client.
const dist = path.join(ROOT, 'dist')
if (fs.existsSync(dist)) {
  app.use(express.static(dist))
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')))
}

app.listen(PORT, () => {
  console.log(`[api] http://localhost:${PORT}  (demo tick ${DEMO_TICK_MS}ms)`)
})
