import type { Outcome } from './markets'

/**
 * Who wins the game.
 *
 * The other markets on this app are priced off a move policy, which says
 * nothing about a result forty moves away. This one is priced the way a
 * bookmaker would open a line before kick-off and then nudge it: a rating
 * prior, moved by what is actually on the board.
 *
 * Elo already answers "expected score", and expected score is
 * `win + draw/2` — so the draw has to be carved back out of it before the
 * two win prices mean anything. The draw rate is the one number here that
 * is not derived: it comes from how often games at each time control are
 * actually drawn, and it varies far too much between bullet and classical
 * to use a single figure.
 */

export const DRAW_RATE: Record<string, number> = {
  ultraBullet: 0.03,
  bullet: 0.04,
  blitz: 0.06,
  rapid: 0.11,
  classical: 0.22,
  correspondence: 0.30,
}

export const DEFAULT_DRAW_RATE = 0.07

/** Rating we assume for a player lichess reports without one. */
export const UNRATED = 1500

/**
 * Pawns of material converted to log-odds. A clean pawn up in a balanced
 * middlegame is worth roughly a 60/40 swing between equals, which is what
 * this constant reproduces; a queen up saturates long before the maths says
 * it should, hence the cap.
 */
export const MATERIAL_WEIGHT = 0.42
export const MATERIAL_CAP = 6

const logit = (p: number) => Math.log(p / (1 - p))
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/** Elo expected score for A against B — win plus half the draws. */
export function expectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400))
}

export interface WinnerInput {
  whiteRating: number | null
  blackRating: number | null
  speed: string | null
  /** Positive when White is ahead, in pawns. */
  material: number
}

export interface WinnerPrices {
  white: number
  draw: number
  black: number
}

export function winnerProbabilities({
  whiteRating,
  blackRating,
  speed,
  material,
}: WinnerInput): WinnerPrices {
  const draw = DRAW_RATE[speed ?? ''] ?? DEFAULT_DRAW_RATE
  const prior = expectedScore(whiteRating ?? UNRATED, blackRating ?? UNRATED)

  // Nudge the prior by material, in log-odds so the edges behave.
  const shift = MATERIAL_WEIGHT * Math.max(-MATERIAL_CAP, Math.min(MATERIAL_CAP, material))
  const score = sigmoid(logit(Math.min(0.99, Math.max(0.01, prior))) + shift)

  // Expected score is win + draw/2, so unpack it and keep both sides positive
  // even when one player is overwhelmingly favoured.
  const white = Math.max(0.005, score - draw / 2)
  const black = Math.max(0.005, 1 - score - draw / 2)
  const total = white + black + draw
  return { white: white / total, draw: draw / total, black: black / total }
}

/** The same prices as tradeable outcomes. */
export function winnerMarket(input: WinnerInput, names?: { white?: string; black?: string }): Outcome[] {
  const p = winnerProbabilities(input)
  return [
    { id: 'winner-w', label: names?.white ?? 'White', fair: p.white, meta: { winner: 'w' } },
    { id: 'winner-draw', label: 'Draw', fair: p.draw, meta: { winner: 'draw' } },
    { id: 'winner-b', label: names?.black ?? 'Black', fair: p.black, meta: { winner: 'b' } },
  ]
}
