import { Chess, type PieceSymbol } from 'chess.js'
import { PIECE_NAME, PIECE_ORDER, fastPolicy, policy, recaptureSquareOf, type FastMove, type PolicyContext } from './policy'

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
/* Market 1 — will the next move be a capture?                         */
/* ------------------------------------------------------------------ */

export function captureMarket(chess: Chess, ply: number): Outcome[] {
  const moves = policy(chess, contextFor(chess, ply))
  let yes = 0
  const squares: string[] = []
  for (const m of moves) {
    if (m.move.captured) {
      yes += m.prob
      if (m.prob > 0.02) squares.push(m.move.to)
    }
  }
  const fair = shrink(yes, CAPTURE_BASE_RATE, CAPTURE_SHRINK)
  return [
    { id: 'capture-yes', label: 'Yes', fair, squares },
    { id: 'capture-no', label: 'No', fair: 1 - fair },
  ]
}

/* ------------------------------------------------------------------ */
/* Market 2 — which piece moves next?                                  */
/* ------------------------------------------------------------------ */

function pieceMassAt(chess: Chess, ply: number): { mass: Record<PieceSymbol, number>; squares: Record<PieceSymbol, string[]> } {
  const mass = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 } as Record<PieceSymbol, number>
  const squares = { p: [], n: [], b: [], r: [], q: [], k: [] } as Record<PieceSymbol, string[]>
  for (const m of policy(chess, contextFor(chess, ply))) {
    mass[m.move.piece] += m.prob
    if (m.prob > 0.03) squares[m.move.piece].push(m.move.to)
  }
  return { mass, squares }
}

/**
 * The piece market for a chosen player.
 *
 * When that player is to move this is simply the ply-1 policy. When they are
 * *not* to move we have to price their reply, which means marginalising over
 * what the opponent does first: expand the top `PLY2_BRANCHING` replies by
 * probability, compute the piece distribution after each, and mix by weight.
 * Truncating at 12 keeps >90% of the mass in practice while staying fast
 * enough to reprice inside a single animation frame.
 */
export function pieceMarket(chess: Chess, ply: number, forColor: 'w' | 'b'): {
  outcomes: Outcome[]
  depth: 1 | 2
  coverage: number
} {
  const toMove = chess.turn()

  if (toMove === forColor) {
    const { mass, squares } = pieceMassAt(chess, ply)
    return { outcomes: toOutcomes(mass, squares), depth: 1, coverage: 1 }
  }

  const replies = policy(chess, contextFor(chess, ply)).slice(0, PLY2_BRANCHING)
  const coverage = replies.reduce((a, m) => a + m.prob, 0)
  const mixed = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 } as Record<PieceSymbol, number>
  const squares = { p: [], n: [], b: [], r: [], q: [], k: [] } as Record<PieceSymbol, string[]>

  for (const reply of replies) {
    chess.move({ from: reply.move.from, to: reply.move.to, promotion: reply.move.promotion })
    try {
      if (chess.isGameOver()) continue
      const { mass } = pieceMassAt(chess, ply + 1)
      const w = reply.prob / (coverage || 1)
      for (const piece of PIECE_ORDER) mixed[piece] += w * mass[piece]
    } finally {
      chess.undo()
    }
  }

  return { outcomes: toOutcomes(mixed, squares), depth: 2, coverage }
}

function toOutcomes(mass: Record<PieceSymbol, number>, squares: Record<PieceSymbol, string[]>): Outcome[] {
  const total = PIECE_ORDER.reduce((a, p) => a + mass[p], 0) || 1
  // A piece with no legal move stays at zero — that is a fact about the
  // position, not model uncertainty, so it is exempt from the shrink.
  const legal = PIECE_ORDER.filter((p) => mass[p] > 0)
  const baseTotal = legal.reduce((a, p) => a + PIECE_BASE_RATE[p], 0) || 1
  return PIECE_ORDER.map((piece) => ({
    id: `piece-${piece}`,
    label: PIECE_NAME[piece],
    fair:
      mass[piece] > 0
        ? shrink(mass[piece] / total, PIECE_BASE_RATE[piece] / baseTotal, PIECE_SHRINK)
        : 0,
    squares: squares[piece].slice(0, 6),
    meta: { piece },
  }))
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
