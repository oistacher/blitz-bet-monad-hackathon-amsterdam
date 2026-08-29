import { PositionTracker } from './position.js'

/**
 * Server-side port of src/lib/settlement.ts. The frontend settles paper
 * positions against the same PlayedMove stream; this module answers the same
 * questions for the mirrored on-chain bets, using a chess.js board per stream
 * instead of the client's one.
 */

export const HORIZON_BUCKETS = [
  { id: 'check-1-2', label: '1-2', from: 1, to: 2 },
  { id: 'check-3-5', label: '3-5', from: 3, to: 5 },
  { id: 'check-6-10', label: '6-10', from: 6, to: 10 },
  { id: 'check-11+', label: '11+', from: 11, to: null },
]

const horizonBackstop = () => HORIZON_BUCKETS[HORIZON_BUCKETS.length - 1].from - 1

/**
 * Tracks one game: replays each `lm` UCI through a chess.js board so every
 * played ply carries the capture/piece/check facts the claims are about.
 * FEN wiring is inconsistent across lichess endpoints (see position.js), so
 * moves are authoritative and FEN is only the fallback.
 */
export class MoveTracker {
  constructor(initialFen = null) {
    this.tracker = new PositionTracker(initialFen)
    this.record = [] // PlayedMove[]
  }

  /** Apply one wire update; returns the PlayedMove, or null if nothing moved. */
  apply({ lm, fen, ply, san }) {
    const board = this.tracker.chess
    let played = null
    if (lm) {
      try {
        played = board.move({
          from: lm.slice(0, 2),
          to: lm.slice(2, 4),
          promotion: lm.length > 4 ? lm[4] : undefined,
        })
      } catch { /* joined mid-game or dropped a frame - fall back to FEN */ }
    }
    if (!played) this.tracker.update({ lm, fen })
    if (!played) return null
    const move = {
      ply: ply ?? this.record.length + 1,
      san: played.san || san || '',
      piece: played.piece,
      color: played.color,
      captured: Boolean(played.captured),
      check: (played.san || '').endsWith('+') || (played.san || '').endsWith('#'),
    }
    this.record.push(move)
    return move
  }

  moves() { return this.record }
}

/**
 * Decide one position against the moves played since it opened. Returns null
 * while the question is still open, else { outcomeWon, won, reason, atPly }.
 */
export function resolve(position, moves) {
  const claim = position.claim
  const since = moves.filter((m) => m.ply > position.openedAtPly)

  let outcomeWon = null
  let reason = ''
  let atPly = position.settlesAtPly

  if (claim.kind === 'capture') {
    const move = since.find((m) => m.ply === position.openedAtPly + 1)
    if (!move) return null
    outcomeWon = move.captured === claim.want
    reason = `${move.san} ${move.captured ? 'captured' : 'did not capture'}`
    atPly = move.ply
  } else if (claim.kind === 'piece') {
    const move = since.find((m) => m.ply === position.settlesAtPly)
    if (!move) return null
    outcomeWon = move.piece === claim.want
    reason = `${move.san} moved the ${move.piece}`
    atPly = move.ply
  } else {
    const check = since.find((m) => m.check)
    if (check) {
      const delta = check.ply - position.openedAtPly
      const inBucket = delta >= claim.from && (claim.to === null || delta <= claim.to)
      // Any check at all closes every bucket: "the next check" has happened
      // and its distance is now known, even when it lands in a later window.
      outcomeWon = inBucket
      reason = `check on ${check.san}, ${delta} ${delta === 1 ? 'ply' : 'plies'} later`
      atPly = check.ply
    } else {
      const last = since[since.length - 1]
      if (!last || last.ply < position.settlesAtPly) return null
      outcomeWon = claim.to === null
      reason = `no check within ${position.settlesAtPly - position.openedAtPly} plies`
      atPly = last.ply
    }
  }

  // 'sell' is a bet on the complement, so its position wins when the claim loses.
  const won = position.side === 'buy' ? outcomeWon : !outcomeWon
  return { outcomeWon, won, reason, atPly }
}

/**
 * Resolve everything the board can now answer. Mirrors settleAll(): settled
 * entries leave `open`, everything still undecided stays in it.
 */
export function settleAll(positions, moves) {
  const settled = []
  const open = []
  for (const position of positions) {
    const result = resolve(position, moves)
    if (result) settled.push({ ...result, position })
    else open.push(position)
  }
  return { settled, open }
}