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
  | { kind: 'capture'; want: boolean; color: 'w' | 'b' }
  | { kind: 'blunder'; want: boolean; color: 'w' | 'b' }
  | { kind: 'piece'; want: string; color: 'w' | 'b' }
  | { kind: 'horizon'; from: number; to: number | null }
  | { kind: 'winner'; want: 'w' | 'b' | 'draw' }

export interface PlayedMove {
  ply: number
  san: string
  piece: string
  color: 'w' | 'b'
  captured: boolean
  check: boolean
  /**
   * Whether the move shed material — `isBlunder` in ./markets, judged against
   * the position it was played from.
   *
   * Every other field here is legible from the SAN string alone, which is why
   * settlement can work off a move list and never needs a board. This one is
   * not: "Qd5" hangs the queen or wins a pawn depending entirely on what the
   * other twenty pieces are doing, and no amount of string parsing recovers
   * that. It has to be stamped on where the move is produced, by the one place
   * that still has the board in hand.
   *
   * Optional because nothing stamps it yet. `undefined` is not "no": it is "we
   * were never told", and `resolve` treats the two differently.
   */
  blunder?: boolean
}

/** How the game finished, once it has. */
export interface Ending {
  over: boolean
  winner: 'w' | 'b' | 'draw' | null
}

export interface Settled {
  position: Position
  won: boolean
  /** The stake came back untouched: nothing on the board ever answered it. */
  voided?: boolean
  /** Cents returned to cash: 100 per share, or nothing. */
  payout: number
  /** Cents of profit or loss against what the position cost. */
  pnl: number
  reason: string
  atPly: number
}

/** Which ply can first answer this claim. */
export function settlesAtPly(claim: Claim, openedAtPly: number, depth: 1 | 2): number {
  // The result is not answered by any ply — only by the game ending — so it
  // gets a backstop far past anything the board will reach.
  if (claim.kind === 'winner') return openedAtPly + 9999
  // Both per-player markets are answered by that player's next move, which is
  // one ply away when they are on turn and two when they are not.
  if (claim.kind !== 'horizon') return openedAtPly + depth
  // A horizon bet can resolve early on a check; this is its backstop.
  return openedAtPly + (HORIZON_BUCKETS.at(-1)?.from ?? 11) - 1
}

const stake = (p: Position) => (p.side === 'buy' ? p.avgPrice : 100 - p.avgPrice) * p.shares

/**
 * Decide one position against the moves played since it was opened. Returns
 * null while the question is still open.
 */
export function resolve(position: Position, moves: PlayedMove[], ending?: Ending): Settled | null {
  const claim = position.claim
  const since = moves.filter((m) => m.ply > position.openedAtPly)

  let outcomeWon: boolean | null = null
  let reason = ''
  let atPly = position.settlesAtPly

  if (claim.kind === 'winner') {
    if (!ending?.over || !ending.winner) return null
    outcomeWon = ending.winner === claim.want
    reason =
      ending.winner === 'draw'
        ? 'game drawn'
        : `${ending.winner === 'w' ? 'White' : 'Black'} won`
    atPly = moves.at(-1)?.ply ?? position.openedAtPly
  } else if (claim.kind === 'capture') {
    const move = since.find((m) => m.ply === position.settlesAtPly)
    if (!move) return null
    // The settling ply is this player's own move, so the colour guard only
    // fires if the game deviated from what we priced.
    outcomeWon = move.color === claim.color && move.captured === claim.want
    reason = `${move.san} ${move.captured ? 'captured' : 'did not capture'}`
    atPly = move.ply
  } else if (claim.kind === 'blunder') {
    const move = since.find((m) => m.ply === position.settlesAtPly)
    if (!move) return null
    // Settles like the capture claim — that player's own next move — but on a
    // fact the move list may not be carrying. Until the stream stamps
    // `blunder`, an unstamped move settles clean. That is a real bias and it
    // is deliberately the *boring* one: the base rate says clean is right
    // about 96 times in 100, and being consistently wrong on the same side is
    // something a reader can see and price around. Guessing from the SAN would
    // be wrong at random, which is worse than being wrong on purpose.
    const blundered = move.blunder === true
    outcomeWon = move.color === claim.color && blundered === claim.want
    reason =
      move.blunder === undefined
        ? `${move.san} — no material read on this move, settled as clean`
        : `${move.san} ${blundered ? 'shed material' : 'kept material'}`
    atPly = move.ply
  } else if (claim.kind === 'piece') {
    const move = since.find((m) => m.ply === position.settlesAtPly)
    if (!move) return null
    outcomeWon = move.color === claim.color && move.piece === claim.want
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

/**
 * Resolve everything this game can now answer, and bank the proceeds.
 *
 * `gameId` is not bookkeeping: a bet placed from the index carries the same
 * outcome id as the same bet on any other game, so without it the first game
 * you opened would settle a wager written on a board it has never seen.
 */
export function settleAll(
  portfolio: Portfolio,
  moves: PlayedMove[],
  ending: Ending | undefined,
  gameId: string,
): SettlementRound {
  const settled: Settled[] = []
  const open: Position[] = []
  for (const position of portfolio.positions) {
    const result = position.gameId === gameId ? resolve(position, moves, ending) : null
    if (result) settled.push(result)
    else open.push(position)
  }
  if (settled.length === 0) return { portfolio, settled }
  const proceeds = settled.reduce((a, s) => a + s.payout, 0)
  return { portfolio: { cash: portfolio.cash + proceeds, positions: open }, settled }
}

/**
 * Hand back the premium on everything this game can no longer answer.
 *
 * "Does White capture on move 34" is a question a finished game never reaches.
 * Left alone those positions sit open for the rest of the session holding cash
 * against a board that has stopped moving, and the end-of-game summary quietly
 * omits them — so the one screen that claims to say what the game cost you
 * would be wrong. A void is not a loss and not a win: the stake returns and the
 * P&L is zero, which is what an exchange does with an unresolvable market.
 */
export function voidOpen(portfolio: Portfolio, gameId: string): SettlementRound {
  const settled: Settled[] = []
  const open: Position[] = []
  for (const position of portfolio.positions) {
    if (position.gameId !== gameId) {
      open.push(position)
      continue
    }
    settled.push({
      position,
      won: false,
      voided: true,
      payout: stake(position),
      pnl: 0,
      reason: 'game ended before this could settle',
      atPly: position.openedAtPly,
    })
  }
  if (settled.length === 0) return { portfolio, settled }
  const refund = settled.reduce((a, s) => a + s.payout, 0)
  return { portfolio: { cash: portfolio.cash + refund, positions: open }, settled }
}
