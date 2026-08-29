import { HORIZON_BUCKETS } from './markets'
import type { Position, Portfolio } from './portfolio'

/**
 * These markets resolve every move, not at the end of the game.
 *
 * "Is the next move a capture" is answered by the very next ply, and a position
 * carried past it is not a live bet — marking it against the new position's
 * fair value would report a P&L for a wager that already won or lost. So each
 * position records what would settle it and when, and the moment the board
 * reaches that ply it pays out at 100¢ or nothing.
 */

export type Claim =
  | { kind: 'capture'; want: boolean }
  | { kind: 'piece'; want: string; color: 'w' | 'b' }
  | { kind: 'horizon'; from: number; to: number | null }

export interface PlayedMove {
  ply: number
  san: string
  piece: string
  color: 'w' | 'b'
  captured: boolean
  check: boolean
}

export interface Settled {
  position: Position
  won: boolean
  /** Cents returned to cash: 100 per share, or nothing. */
  payout: number
  /** Cents of profit or loss against what the position cost. */
  pnl: number
  reason: string
  atPly: number
}

/** Which ply can first answer this claim. */
export function settlesAtPly(claim: Claim, openedAtPly: number, depth: 1 | 2): number {
  if (claim.kind === 'capture') return openedAtPly + 1
  if (claim.kind === 'piece') return openedAtPly + depth
  // A horizon bet can resolve early on a check; this is its backstop.
  return openedAtPly + (HORIZON_BUCKETS.at(-1)?.from ?? 11) - 1
}

const stake = (p: Position) => (p.side === 'buy' ? p.avgPrice : 100 - p.avgPrice) * p.shares

/**
 * Decide one position against the moves played since it was opened. Returns
 * null while the question is still open.
 */
export function resolve(position: Position, moves: PlayedMove[]): Settled | null {
  const claim = position.claim
  const since = moves.filter((m) => m.ply > position.openedAtPly)

  let outcomeWon: boolean | null = null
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
    reason = `${move.san} moved the ${PIECE_WORD[move.piece] ?? move.piece}`
    atPly = move.ply
  } else {
    const check = since.find((m) => m.check)
    if (check) {
      const delta = check.ply - position.openedAtPly
      const inBucket = delta >= claim.from && (claim.to === null || delta <= claim.to)
      // A check inside a *later* bucket's window has not settled this one yet;
      // but any check at all closes every bucket, because "the next check" has
      // now happened and its distance is known.
      outcomeWon = inBucket
      reason = `check on ${check.san}, ${delta} ${delta === 1 ? 'ply' : 'plies'} later`
      atPly = check.ply
    } else {
      const last = since.at(-1)
      if (!last || last.ply < position.settlesAtPly) return null
      outcomeWon = claim.to === null
      reason = `no check within ${position.settlesAtPly - position.openedAtPly} plies`
      atPly = last.ply
    }
  }

  const won = position.side === 'buy' ? outcomeWon : !outcomeWon
  const payout = won ? position.shares * 100 : 0
  return { position, won, payout, pnl: payout - stake(position), reason, atPly }
}

const PIECE_WORD: Record<string, string> = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
}

export interface SettlementRound {
  portfolio: Portfolio
  settled: Settled[]
}

/** Resolve everything the board can now answer, and bank the proceeds. */
export function settleAll(portfolio: Portfolio, moves: PlayedMove[]): SettlementRound {
  const settled: Settled[] = []
  const open: Position[] = []
  for (const position of portfolio.positions) {
    const result = resolve(position, moves)
    if (result) settled.push(result)
    else open.push(position)
  }
  if (settled.length === 0) return { portfolio, settled }
  const proceeds = settled.reduce((a, s) => a + s.payout, 0)
  return { portfolio: { cash: portfolio.cash + proceeds, positions: open }, settled }
}
