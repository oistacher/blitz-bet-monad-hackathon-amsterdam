import { Chess } from 'chess.js'
import { DEMO_GAMES, DEMO_INDEX } from './demo-games.js'

/** Expand a bundled PGN into the per-ply frames the client consumes. */
export function loadDemoGame(id) {
  const game = DEMO_INDEX.get(id) || DEMO_GAMES[0]
  const chess = new Chess()
  chess.loadPgn(game.pgn)
  const moves = chess.history({ verbose: true })

  const replay = new Chess()
  let wc = game.initialClock
  let bc = game.initialClock
  const frames = [{ fen: replay.fen(), lm: null, wc, bc, ply: 0, san: null }]

  moves.forEach((m, i) => {
    replay.move(m.san)
    // A plausible, deterministic think time: quiet moves are fast, captures and
    // checks are slow, and everyone speeds up as the clock burns down.
    const base = 3 + ((i * 7919) % 9)
    const spice = (m.captured ? 4 : 0) + (m.san.includes('+') ? 3 : 0)
    const spent = Math.max(1, base + spice - Math.floor(i / 12))
    if (m.color === 'w') wc = Math.max(0, wc - spent + game.increment)
    else bc = Math.max(0, bc - spent + game.increment)
    frames.push({
      fen: replay.fen(),
      lm: m.from + m.to + (m.promotion || ''),
      wc,
      bc,
      ply: i + 1,
      san: m.san,
    })
  })

  return { game, frames, final: replay }
}

export function demoGameList() {
  return DEMO_GAMES.map((g) => ({
    id: g.id,
    name: g.name,
    event: g.event,
    speed: g.speed,
    white: g.white,
    black: g.black,
  }))
}
