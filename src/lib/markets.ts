import { Chess, type Move, type PieceSymbol } from 'chess.js'
import {
  PIECE_NAME,
  PIECE_ORDER,
  TEMPERATURE,
  VALUE,
  exposure,
  fastPolicy,
  policy,
  recaptureSquareOf,
  type FastMove,
  type PolicyContext,
} from './policy'

export interface Outcome {
  id: string
  label: string
  /** Model fair value, 0..1. */
  fair: number
  /** Squares this outcome would light up on the board, for the hover overlay. */
  squares?: string[]
  meta?: Record<string, unknown>
}

/**
 * Empirical base rates from master play, used to shrink the model toward
 * reality. A policy this simple is confident far beyond what it has earned:
 * left alone it prices a losing capture at 0.1% and quotes the complement at
 * 100¢, which is a number no real market ever shows. Mixing in a base rate is
 * what a market maker actually does with a weak signal, and it keeps every
 * price inside (0,1) as a side effect rather than as a clamp.
 */
export const CAPTURE_BASE_RATE = 0.13
export const CAPTURE_SHRINK = 0.07

/**
 * Material a move has to be expected to shed before it counts as a blunder, in
 * pawns, net of anything it captures on the way in.
 *
 * Two pawns is where annotators have drawn this line for decades, and it is
 * still roughly where an engine report stops saying mistake and starts saying
 * blunder. It also lands in the right place against the piece values above:
 * hanging a minor outright (3.2) counts, and so does handing one over for a
 * pawn (2.2), while giving a pawn back in an exchange (1.0) and even the
 * exchange sacrifice, rook for knight (1.8), do not. Those last two are
 * decisions a player makes; a blunder is something that happens to them.
 */
export const BLUNDER_THRESHOLD = 2.0

/**
 * Blunders are far rarer per move than the post-mortem makes them feel — one
 * decides the game, so it is the one anybody remembers. Lichess's own accuracy
 * data puts a 2000-rated player somewhere near three moves in a hundred and a
 * titled player nearer one; the games on this wire are mostly blitz, where the
 * clock roughly doubles it. 4% splits that difference.
 *
 * The shrink is far heavier than capture's 7% because the signal is far
 * weaker. SAN answers "was that a capture" exactly, so the capture book only
 * shrinks for policy error. Here the model's answer is itself a guess, and a
 * shallow one: a static probe of the landing square that sees nothing of the
 * pin, the fork or the back-rank mate that account for most real blunders. At
 * 25% a position where nothing whatever hangs still quotes 1% rather than
 * zero, which is the honest reading — "this model cannot see a reason", not
 * "there is no reason".
 */
export const BLUNDER_BASE_RATE = 0.04
export const BLUNDER_SHRINK = 0.25

/**
 * How often a player is simply not looking. This is the constant the whole
 * market turns on, and it exists because of a circularity that shows up the
 * moment you try to price this off the policy directly.
 *
 * The policy already knows these moves are bad — dropping a queen costs it ten
 * pawns of score, the softmax takes that to `exp(-16)`, and the honest reading
 * of the policy's own distribution is that nobody ever blunders. Measured over
 * the bench positions it comes out at 0.00-0.14%, which is precisely the dead
 * market this replaced. The policy is not wrong; it is answering a different
 * question. It says what a player who *sees* the danger does. A blunder is
 * what happens when they do not see it.
 *
 * So the quote mixes two players: with probability BLINDNESS one who is blind
 * to the safety term and picks on everything else — material, checks,
 * activity — and otherwise the policy as written. 15% is set so that over a
 * normal game the mixture averages back onto the base rate above, which keeps
 * the two constants telling one story instead of fighting each other. It also
 * puts the interesting variation in the right place: the blind player is drawn
 * to exactly the moves that look best and lose material, so a sharp position
 * full of tempting captures prices four or five times a quiet one.
 */
export const BLUNDER_BLINDNESS = 0.15

/** Share of all moves played by each piece type, averaged over master games. */
export const PIECE_BASE_RATE: Record<string, number> = {
  p: 0.35, n: 0.17, b: 0.15, r: 0.18, q: 0.1, k: 0.05,
}
export const PIECE_SHRINK = 0.06

/** Add-alpha smoothing on the rollout's bucket counts. */
export const HORIZON_ALPHA = 1.5

const shrink = (p: number, base: number, lambda: number) => (1 - lambda) * p + lambda * base

/** How many of the side-to-move's replies we expand when pricing ply-2. */
export const PLY2_BRANCHING = 12

function contextFor(chess: Chess, ply: number): PolicyContext {
  return { recaptureSquare: recaptureSquareOf(chess), ply }
}

/* ------------------------------------------------------------------ */
/* Markets 1 and 2 — one player's capture, blunder and piece books     */
/* ------------------------------------------------------------------ */

export interface ColorMarkets {
  /** Will this player's next move be a capture? */
  capture: Outcome[]
  /** Will it hang material? */
  blunder: Outcome[]
  /** Which piece will this player move? */
  piece: Outcome[]
  /** 1 when this player is to move, 2 when we price through the reply. */
  depth: 1 | 2
  /** Share of the opponent's reply mass expanded at depth 2. */
  coverage: number
}

interface Mass {
  capture: number
  captureSquares: string[]
  blunder: number
  blunderSquares: string[]
  piece: Record<PieceSymbol, number>
  pieceSquares: Record<PieceSymbol, string[]>
}

const emptyMass = (): Mass => ({
  capture: 0,
  captureSquares: [],
  blunder: 0,
  blunderSquares: [],
  piece: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 } as Record<PieceSymbol, number>,
  pieceSquares: { p: [], n: [], b: [], r: [], q: [], k: [] } as Record<PieceSymbol, string[]>,
})

/**
 * Does a move that expects to shed `shed` pawns of material, having captured
 * `captured` on the way in, count as a blunder?
 *
 * The netting is the whole reason this is a function rather than a comparison.
 * A queen who steps onto a square the enemy covers is dropping nine pawns if
 * she walked there and nothing at all if she took the other queen on the way —
 * same probe, same number, opposite verdicts. Without the net every recapture
 * in the game prices as a blunder and the market is noise.
 */
function blundered(shed: number, captured?: PieceSymbol): boolean {
  return shed - (captured ? VALUE[captured] : 0) > BLUNDER_THRESHOLD
}

/**
 * Judge one concrete move against the same definition the market quotes, from
 * the position *before* it is played.
 *
 * Nothing in the pricing path calls this — pricing reads `shed` off the policy
 * pass for free, and re-probing every move would double the cost of the pass.
 * It exists for the other side of the trade: settlement is handed a move list
 * with no board attached, so whoever does own a board when a move arrives has
 * to stamp the verdict on it there. Keeping that stamp and the quote on one
 * definition is the only way the market settles against what it priced.
 */
export function isBlunder(chess: Chess, move: Move): boolean {
  const me = move.color
  const them = me === 'w' ? 'b' : 'w'
  return blundered(exposure(chess, move, them, me, false).shed, move.captured)
}

/** One policy pass, read for all three markets at once. */
function massAt(chess: Chess, ply: number): Mass {
  const out = emptyMass()
  // The blind player's distribution, built as a reweighting of the policy's
  // own rather than a second pass over the board. Multiplying a move's
  // probability by `exp(penalty / T)` cancels the safety term straight out of
  // the softmax it was baked into, so this is the same arithmetic a second
  // scoring pass would arrive at — for the cost of one exponential per move
  // and no board mutation at all.
  let blindTotal = 0
  let blindBlunder = 0
  let aware = 0
  const risky: { to: string; weight: number }[] = []

  for (const m of policy(chess, contextFor(chess, ply))) {
    out.piece[m.move.piece] += m.prob
    if (m.prob > 0.03) out.pieceSquares[m.move.piece].push(m.move.to)
    if (m.move.captured) {
      out.capture += m.prob
      if (m.prob > 0.02) out.captureSquares.push(m.move.to)
    }

    const blind = m.prob * Math.exp(m.penalty / TEMPERATURE)
    blindTotal += blind
    // `shed` is what the safety probe already measured while scoring this
    // move — the one term in the score that costs a play-and-look. Read here
    // it is free; asked for again it would be the most expensive thing on the
    // tick, and there are two of these passes per player per reprice.
    if (blundered(m.shed, m.move.captured)) {
      aware += m.prob
      blindBlunder += blind
      risky.push({ to: m.move.to, weight: blind })
    }
  }

  const blindShare = blindTotal > 0 ? blindBlunder / blindTotal : 0
  out.blunder = BLUNDER_BLINDNESS * blindShare + (1 - BLUNDER_BLINDNESS) * aware

  // Ranked by how likely the blind player is to walk onto each square, not by
  // the policy's own ranking — under the policy every one of these is a
  // rounding error, and sorting by it would light the board up in move order.
  out.blunderSquares = risky
    .filter((r) => r.weight > 0.005 * blindTotal)
    .sort((a, b) => b.weight - a.weight)
    .map((r) => r.to)

  return out
}

/**
 * One player's whole book.
 *
 * When that player is to move this is simply the ply-1 policy. When they are
 * *not* to move we have to price their reply, which means marginalising over
 * what the opponent does first: expand the top `PLY2_BRANCHING` replies by
 * probability, compute the distribution after each, and mix by weight.
 * Truncating at 12 keeps >90% of the mass in practice while staying fast
 * enough to reprice inside a single animation frame.
 *
 * All three books ride the same expansion, so quoting the set costs no more
 * than quoting any one of them alone — which is what makes a book per player
 * affordable at all.
 */
export function marketsFor(chess: Chess, ply: number, forColor: 'w' | 'b'): ColorMarkets {
  if (chess.turn() === forColor) {
    return { ...toMarkets(massAt(chess, ply), forColor), depth: 1, coverage: 1 }
  }

  const replies = policy(chess, contextFor(chess, ply)).slice(0, PLY2_BRANCHING)
  const coverage = replies.reduce((a, m) => a + m.prob, 0)
  const mixed = emptyMass()

  for (const reply of replies) {
    chess.move({ from: reply.move.from, to: reply.move.to, promotion: reply.move.promotion })
    try {
      if (chess.isGameOver()) continue
      const mass = massAt(chess, ply + 1)
      const w = reply.prob / (coverage || 1)
      mixed.capture += w * mass.capture
      mixed.blunder += w * mass.blunder
      for (const piece of PIECE_ORDER) mixed.piece[piece] += w * mass.piece[piece]
    } finally {
      chess.undo()
    }
  }

  return { ...toMarkets(mixed, forColor), depth: 2, coverage }
}

function toMarkets(
  mass: Mass,
  color: 'w' | 'b',
): { capture: Outcome[]; blunder: Outcome[]; piece: Outcome[] } {
  const fair = shrink(mass.capture, CAPTURE_BASE_RATE, CAPTURE_SHRINK)
  const capture: Outcome[] = [
    {
      id: `capture-${color}-yes`,
      label: 'Yes',
      fair,
      squares: mass.captureSquares.slice(0, 6),
      meta: { color, want: true },
    },
    { id: `capture-${color}-no`, label: 'No', fair: 1 - fair, meta: { color, want: false } },
  ]

  const blunderFair = shrink(mass.blunder, BLUNDER_BASE_RATE, BLUNDER_SHRINK)
  const blunder: Outcome[] = [
    {
      id: `blunder-${color}-yes`,
      label: 'Yes',
      fair: blunderFair,
      squares: mass.blunderSquares.slice(0, 6),
      meta: { color, want: true },
    },
    { id: `blunder-${color}-no`, label: 'No', fair: 1 - blunderFair, meta: { color, want: false } },
  ]

  const total = PIECE_ORDER.reduce((a, p) => a + mass.piece[p], 0) || 1
  // A piece with no legal move stays at zero — that is a fact about the
  // position, not model uncertainty, so it is exempt from the shrink.
  const legal = PIECE_ORDER.filter((p) => mass.piece[p] > 0)
  const baseTotal = legal.reduce((a, p) => a + PIECE_BASE_RATE[p], 0) || 1
  const piece: Outcome[] = PIECE_ORDER.map((p) => ({
    id: `piece-${color}-${p}`,
    label: PIECE_NAME[p],
    fair:
      mass.piece[p] > 0
        ? shrink(mass.piece[p] / total, PIECE_BASE_RATE[p] / baseTotal, PIECE_SHRINK)
        : 0,
    squares: mass.pieceSquares[p].slice(0, 6),
    meta: { piece: p, color },
  }))

  return { capture, blunder, piece }
}

/* ------------------------------------------------------------------ */
/* Market 3 — how soon is the next check or mate?                      */
/* ------------------------------------------------------------------ */

export interface HorizonBucket {
  id: string
  label: string
  /** Inclusive ply range; `null` upper bound means "or never". */
  from: number
  to: number | null
}

export const HORIZON_BUCKETS: HorizonBucket[] = [
  { id: 'check-1-2', label: '1–2', from: 1, to: 2 },
  { id: 'check-3-5', label: '3–5', from: 3, to: 5 },
  { id: 'check-6-10', label: '6–10', from: 6, to: 10 },
  { id: 'check-11+', label: '11+', from: 11, to: null },
]

export const HORIZON_PLIES = 10
export const DEFAULT_PLAYOUTS = 700

export function bucketFor(plies: number | null): string {
  if (plies === null) return 'check-11+'
  for (const b of HORIZON_BUCKETS) {
    if (plies >= b.from && (b.to === null || plies <= b.to)) return b.id
  }
  return 'check-11+'
}

/** Sample one move from a policy given a uniform draw in [0,1). */
export function sample<T extends { prob: number }>(moves: T[], u: number): T {
  let acc = 0
  for (const m of moves) {
    acc += m.prob
    if (u < acc) return m
  }
  return moves[moves.length - 1]
}

/**
 * Monte-Carlo the horizon to the next check or mate. Returns raw counts per
 * bucket plus the number of playouts, so the caller can compute a standard
 * error and decide whether the number is worth quoting.
 */
export function horizonRollout(fen: string, ply: number, playouts: number, rng: () => number): {
  counts: Record<string, number>
  playouts: number
  mateShare: number
} {
  const counts: Record<string, number> = {}
  for (const b of HORIZON_BUCKETS) counts[b.id] = 0
  let mates = 0

  for (let i = 0; i < playouts; i += 1) {
    const chess = new Chess(fen)
    let found: number | null = null
    let recaptureSquare: string | null = null
    for (let depth = 1; depth <= HORIZON_PLIES; depth += 1) {
      const moves: FastMove[] = fastPolicy(chess, { recaptureSquare, ply: ply + depth - 1 })
      if (moves.length === 0) break
      const chosen = sample(moves, rng())
      chess.move(chosen.san)
      recaptureSquare = chosen.captured ? chosen.to : null
      // SAN already carries the check/mate suffix, so we get the answer for
      // free. Asking chess.js instead would regenerate every legal move twice
      // per ply, which is most of the rollout's cost.
      if (chosen.mate) { found = depth; mates += 1; break }
      if (chosen.check) { found = depth; break }
    }
    counts[bucketFor(found)] += 1
  }

  return { counts, playouts, mateShare: mates / playouts }
}

/**
 * Bucket frequencies with add-alpha smoothing. A bucket that happened to draw
 * zero playouts is not impossible, it is merely unobserved, and quoting it at
 * zero would offer free money on the other side.
 */
export function horizonOutcomes(counts: Record<string, number>, playouts: number): Outcome[] {
  const denominator = playouts + HORIZON_ALPHA * HORIZON_BUCKETS.length
  return HORIZON_BUCKETS.map((b) => ({
    id: b.id,
    label: `${b.label} plies`,
    fair: playouts > 0 ? ((counts[b.id] || 0) + HORIZON_ALPHA) / denominator : 0.25,
  }))
}

/** Standard error of a proportion at this playout count, in probability units. */
export function horizonStdError(p: number, playouts: number): number {
  if (playouts <= 0) return 0.5
  return Math.sqrt(Math.max(p * (1 - p), 1e-6) / playouts)
}
