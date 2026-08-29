import { readNdjson } from './ndjson.js'
import { PositionTracker } from './position.js'

const LICHESS = 'https://lichess.org'
const UA = 'gambit-chess-market/0.1 (hackathon demo; https://github.com/bel0vskiy/monad_blitz_amsterdam)'

function headers() {
  const h = { 'User-Agent': UA, Accept: 'application/x-ndjson' }
  // Optional. A token lifts the anonymous rate limit; the app works without one.
  if (process.env.LICHESS_TOKEN) h.Authorization = `Bearer ${process.env.LICHESS_TOKEN}`
  return h
}

export class LichessUnreachable extends Error {}

async function get(path, accept = 'application/json') {
  const res = await fetch(`${LICHESS}${path}`, {
    headers: { ...headers(), Accept: accept },
    signal: AbortSignal.timeout(12_000),
  }).catch((err) => {
    throw new LichessUnreachable(err.message)
  })
  if (res.status === 429) throw new LichessUnreachable('rate limited by lichess (429)')
  if (!res.ok) throw new LichessUnreachable(`lichess responded ${res.status}`)
  return res
}

/** Current featured game per TV channel: { Blitz: { gameId, user, rating, color }, ... } */
export async function tvChannels() {
  const res = await get('/api/tv/channels')
  return res.json()
}

function normalisePlayer(p) {
  if (!p) return { name: 'Anonymous', title: null, rating: null }
  const user = p.user || p
  return {
    name: user.name || user.id || 'Anonymous',
    title: user.title || null,
    rating: p.rating ?? user.rating ?? null,
  }
}

/**
 * Both sides of several games in one request. `/api/tv/channels` only names the
 * featured player, so the lobby asks the bulk export for the opponent and the
 * speed. Returns `Map<gameId, { speed, white, black }>`; ids lichess declines to
 * return are simply missing from the map, and callers must cope with that.
 */
export async function gamesByIds(ids) {
  if (!ids.length) return new Map()
  // Everything but the player block is dead weight here — ask for none of it.
  const query = 'moves=false&pgnInJson=false&tags=false&clocks=false&evals=false&opening=false'
  const res = await fetch(`${LICHESS}/api/games/export/_ids?${query}`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'text/plain' },
    body: ids.join(','),
    signal: AbortSignal.timeout(8_000),
  }).catch((err) => {
    throw new LichessUnreachable(err.message)
  })
  if (!res.ok || !res.body) throw new LichessUnreachable(`bulk export responded ${res.status}`)

  const byId = new Map()
  // A stream cut short by the timeout still leaves the lines we already parsed,
  // so a partial answer beats no answer at all.
  await readNdjson(res, (game) => {
    if (!game?.id) return
    const players = game.players || {}
    byId.set(game.id, {
      speed: game.speed || null,
      white: normalisePlayer(players.white),
      black: normalisePlayer(players.black),
    })
  }).catch(() => {})
  return byId
}

/**
 * Stream one ongoing game. Calls `onEvent({type, payload})` with the same
 * envelope the demo replay produces, so the client has a single code path.
 */
export async function streamGame(gameId, onEvent, signal) {
  const res = await fetch(`${LICHESS}/api/stream/game/${encodeURIComponent(gameId)}`, {
    headers: headers(),
    signal,
  }).catch((err) => {
    throw new LichessUnreachable(err.message)
  })
  if (!res.ok || !res.body) throw new LichessUnreachable(`stream ${gameId} responded ${res.status}`)

  let tracker = null
  let ply = 0

  readNdjson(res, (line) => {
    // The first line carries the game metadata; every later line is a position.
    if (!tracker) {
      const initial = line.fen && String(line.fen).split(/\s+/).length >= 6 ? line.fen : undefined
      tracker = new PositionTracker(initial || 'startpos')
      if (!initial && line.fen) tracker.update({ fen: line.fen })
      ply = Number.isFinite(line.turns) ? line.turns : 0
      const players = line.players || {}
      onEvent({
        type: 'game',
        payload: {
          id: line.id || gameId,
          source: 'live',
          name: `${normalisePlayer(players.white).name} — ${normalisePlayer(players.black).name}`,
          event: [line.speed, line.rated ? 'rated' : 'casual'].filter(Boolean).join(' · '),
          speed: line.speed || 'unknown',
          white: normalisePlayer(players.white),
          black: normalisePlayer(players.black),
          fen: tracker.fen(),
          lm: line.lastMove || null,
          ply,
          wc: null,
          bc: null,
        },
      })
      return
    }
    const moved = tracker.update({ fen: line.fen, lm: line.lm })
    if (moved) ply += 1
    onEvent({
      type: 'position',
      payload: { fen: tracker.fen(), lm: line.lm || null, wc: line.wc ?? null, bc: line.bc ?? null, ply },
    })
    if (tracker.isGameOver()) onEvent({ type: 'end', payload: { reason: 'position is terminal' } })
  }, signal)
    .then(() => onEvent({ type: 'end', payload: { reason: 'stream closed' } }))
    .catch((err) => {
      if (!signal?.aborted) onEvent({ type: 'error', payload: { message: String(err.message || err) } })
    })
}
