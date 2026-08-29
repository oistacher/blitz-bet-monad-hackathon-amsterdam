/**
 * Synthetic order book.
 *
 * There is no counterparty behind this yet — settlement is the on-chain half of
 * the project and does not exist. What this does is turn a model fair value
 * into a two-sided book that behaves like a real one: it is never crossed,
 * never quotes outside 1..99, widens where uncertainty is highest, and is
 * *deterministic* in the position, so a level's size does not flicker between
 * renders when nothing about the game has changed.
 */

export const TICK = 1 // cent
export const LEVELS = 6

export interface BookLevel {
  price: number
  size: number
  /** Cumulative size from the top of the book down to this level. */
  cumulative: number
}

export interface Book {
  bids: BookLevel[] // descending price — best bid first
  asks: BookLevel[] // ascending price — best ask first
  bestBid: number
  bestAsk: number
  mid: number
  spread: number
}

/** FNV-1a. Stable across runs, which is the whole point. */
function hash32(input: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

function jitter(seed: string): number {
  const h = hash32(seed)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

/**
 * Half-spread in cents. Widest where the outcome is a coin flip and the market
 * maker has least idea, tightest in the tails where a cent is a large fraction
 * of the price anyway.
 */
export function halfSpread(fair: number): number {
  return clamp(0.5 + 3.0 * fair * (1 - fair), 0.5, 1.5)
}

export function buildBook(outcomeId: string, fair: number, epoch: string, liquidity = 1): Book {
  const centre = clamp(fair * 100, 1.5, 98.5)
  const hw = halfSpread(fair)

  let bestBid = Math.round(centre - hw)
  let bestAsk = Math.round(centre + hw)
  if (bestAsk <= bestBid) bestAsk = bestBid + TICK
  bestBid = clamp(bestBid, 1, 98)
  bestAsk = clamp(bestAsk, bestBid + TICK, 99)

  const side = (best: number, dir: -1 | 1): BookLevel[] => {
    const out: BookLevel[] = []
    let cumulative = 0
    for (let k = 0; k < LEVELS; k += 1) {
      const price = best + dir * k * TICK
      if (price < 1 || price > 99) break
      // Depth grows away from the touch, the way a real book does.
      const shape = Math.pow(1 + k, 0.8)
      const noise = 0.62 + 0.76 * jitter(`${epoch}:${outcomeId}:${dir}:${k}`)
      const size = Math.max(25, Math.round(180 * liquidity * shape * noise))
      cumulative += size
      out.push({ price, size, cumulative })
    }
    return out
  }

  return {
    bids: side(bestBid, -1),
    asks: side(bestAsk, 1),
    bestBid,
    bestAsk,
    mid: (bestBid + bestAsk) / 2,
    spread: bestAsk - bestBid,
  }
}

/* ------------------------------------------------------------------ */
/* Execution                                                           */
/* ------------------------------------------------------------------ */

export interface Fill {
  shares: number
  cost: number
  avgPrice: number
  levelsConsumed: number
  /** True when the book ran out before the whole order was filled. */
  partial: boolean
}

/** Walk the book, price-time priority, and report what a market order gets. */
export function fillMarketOrder(book: Book, side: 'buy' | 'sell', shares: number): Fill {
  const levels = side === 'buy' ? book.asks : book.bids
  let remaining = shares
  let cost = 0
  let consumed = 0
  for (const level of levels) {
    if (remaining <= 0) break
    const take = Math.min(remaining, level.size)
    cost += take * level.price
    remaining -= take
    consumed += 1
  }
  const filled = shares - remaining
  return {
    shares: filled,
    cost,
    avgPrice: filled > 0 ? cost / filled : 0,
    levelsConsumed: consumed,
    partial: remaining > 0,
  }
}

/* ------------------------------------------------------------------ */
/* Edge — the "перевес" the whole screen is built around               */
/* ------------------------------------------------------------------ */

export type EdgeSide = 'buy' | 'sell' | 'none'

/**
 * Below this the "edge" is smaller than the model's own error and calling it
 * value would be dishonest. Half a cent is also the tick's rounding boundary,
 * so anything under it is as likely an artefact of the quote as a real gap.
 */
export const MIN_EDGE = 0.5

export interface Edge {
  side: EdgeSide
  /** Cents of expected value per share at the quoted price. Always >= 0. */
  cents: number
  /** The price you would trade at to capture it. */
  price: number
  /** cents / price — return on capital if the model is right. */
  ratio: number
}

/**
 * Model fair value against the touch. Buying is attractive when fair is above
 * the ask; selling when fair is below the bid. Inside the spread there is no
 * edge, which is the normal state of a fairly-priced market.
 */
export function edgeOf(fair: number, book: Book): Edge {
  const fairCents = fair * 100
  const buy = fairCents - book.bestAsk
  const sell = book.bestBid - fairCents
  if (buy < MIN_EDGE && sell < MIN_EDGE) return { side: 'none', cents: 0, price: book.mid, ratio: 0 }
  if (buy >= sell) return { side: 'buy', cents: buy, price: book.bestAsk, ratio: buy / Math.max(book.bestAsk, 1) }
  return { side: 'sell', cents: sell, price: book.bestBid, ratio: sell / Math.max(100 - book.bestBid, 1) }
}

/** How much more than 100¢ it costs to buy every outcome — the house's cut. */
export function overround(books: Book[]): number {
  return books.reduce((a, b) => a + b.bestAsk, 0) - 100
}

/* ------------------------------------------------------------------ */
/* Display                                                             */
/* ------------------------------------------------------------------ */

/**
 * Round a set of probabilities to integer percentages that still sum to 100.
 * Naive per-value rounding gives you 99 or 101 and looks broken next to a
 * "these are the only outcomes" claim.
 */
export function largestRemainder(values: number[], total = 100): number[] {
  const scaled = values.map((v) => v * total)
  const floors = scaled.map(Math.floor)
  let remainder = total - floors.reduce((a, b) => a + b, 0)
  const order = scaled
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac)
  const out = floors.slice()
  for (let k = 0; k < order.length && remainder > 0; k += 1, remainder -= 1) {
    out[order[k].i] += 1
  }
  return out
}

export const formatCents = (c: number) => `${c.toFixed(1)}¢`
export const formatSize = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
