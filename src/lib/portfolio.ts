import type { Book } from './book'
import { fillMarketOrder } from './book'
import type { Claim } from './settlement'
import { settlesAtPly } from './settlement'

/**
 * A paper position book. Bets are simulated end to end — this is the seam where
 * on-chain settlement would go, and everything above it is already written in
 * terms of shares, average price and mark-to-market, so swapping the fill for a
 * real one does not change the UI.
 */

export interface Position {
  /** `source:id` of the game this was bet on. */
  gameId: string
  /** How that game reads on a receipt, once you have left it. */
  gameLabel: string
  outcomeId: string
  marketId: string
  label: string
  side: 'buy' | 'sell'
  shares: number
  avgPrice: number
  openedAtPly: number
  /** What has to happen for this to pay out. */
  claim: Claim
  /** The ply that can first answer it. */
  settlesAtPly: number
}

export interface Portfolio {
  cash: number
  positions: Position[]
}

// The paper till is bookkeeping, not a product number: the header shows the
// wallet's real MON instead, so this just has to be deep enough that a demo
// never hits "insufficient cash" on a fill.
export const STARTING_CASH = 1_000_000_00 // cents

export const emptyPortfolio = (): Portfolio => ({ cash: STARTING_CASH, positions: [] })

export interface TradeRequest {
  gameId: string
  gameLabel: string
  marketId: string
  outcomeId: string
  label: string
  side: 'buy' | 'sell'
  shares: number
  ply: number
  claim: Claim
  /** 1 when the market is on the move about to be played, 2 when on the reply. */
  depth: 1 | 2
}

export interface TradeResult {
  portfolio: Portfolio
  filled: number
  avgPrice: number
  rejected: string | null
}

/**
 * Execute against the book. Buying costs `price` per share; selling is buying
 * the complement, so it costs `100 - price`. Either way the maximum loss is
 * bounded by the premium paid, which is what keeps the cash check simple.
 */
export function trade(portfolio: Portfolio, book: Book, req: TradeRequest): TradeResult {
  const fill = fillMarketOrder(book, req.side, req.shares)
  if (fill.shares === 0) {
    return { portfolio, filled: 0, avgPrice: 0, rejected: 'no liquidity at any level' }
  }
  const perShare = req.side === 'buy' ? fill.avgPrice : 100 - fill.avgPrice
  const cost = perShare * fill.shares
  if (cost > portfolio.cash) {
    return { portfolio, filled: 0, avgPrice: 0, rejected: 'insufficient balance' }
  }

  const settles = settlesAtPly(req.claim, req.ply, req.depth)
  // Only merge into a position from the same game, opened on the same ply,
  // that settles on the same ply. Two bets on the same outcome from different
  // moves would otherwise average into one that resolves against the wrong
  // board — and "White wins" carries the same outcome id in every game on the
  // index, so without the game guard a bet placed from the lobby would fold
  // into a bet on somebody else entirely. The opened-ply guard keeps every
  // fill inside the one on-chain market it was mirrored to: a ply-5 two-ply
  // bet and a ply-6 one-ply bet settle together but live in different vaults.
  const existing = portfolio.positions.find(
    (p) =>
      p.gameId === req.gameId &&
      p.outcomeId === req.outcomeId &&
      p.side === req.side &&
      p.openedAtPly === req.ply &&
      p.settlesAtPly === settles,
  )
  const positions = existing
    ? portfolio.positions.map((p) =>
        p === existing
          ? {
              ...p,
              shares: p.shares + fill.shares,
              avgPrice: (p.avgPrice * p.shares + fill.avgPrice * fill.shares) / (p.shares + fill.shares),
            }
          : p,
      )
    : [
        ...portfolio.positions,
        {
          gameId: req.gameId,
          gameLabel: req.gameLabel,
          outcomeId: req.outcomeId,
          marketId: req.marketId,
          label: req.label,
          side: req.side,
          shares: fill.shares,
          avgPrice: fill.avgPrice,
          openedAtPly: req.ply,
          claim: req.claim,
          settlesAtPly: settles,
        },
      ]

  return {
    portfolio: { cash: portfolio.cash - cost, positions },
    filled: fill.shares,
    avgPrice: fill.avgPrice,
    rejected: null,
  }
}

/**
 * How many shares a cash stake buys.
 *
 * Everything below this line is denominated in shares, because that is what
 * settles: a share pays 100¢ or nothing. Nobody thinks in shares, though —
 * they think "I'll put ten dollars on it" — so the ticket the UI carries is
 * cash, and this is the one place it turns into size.
 *
 * The size has to be found by walking the book rather than by dividing the
 * stake by the touch. A cheap outcome has a thin top level, and dividing by
 * the best offer sizes an order that eats four levels behind it: a ten-dollar
 * ticket on a 2¢ tail came back filled at 2.6¢ and cost thirteen. The stake is
 * a budget, so it is spent level by level, and it is a ceiling rather than a
 * target — one share is the floor, because an order for none is not an answer.
 */
export function sharesForStake(book: Book, side: 'buy' | 'sell', stakeCents: number): number {
  const levels = side === 'buy' ? book.asks : book.bids
  let budget = stakeCents
  let shares = 0
  for (const level of levels) {
    const perShare = side === 'buy' ? level.price : 100 - level.price
    if (perShare <= 0) break
    const take = Math.min(level.size, Math.floor(budget / perShare))
    if (take <= 0) break
    shares += take
    budget -= take * perShare
  }
  return Math.max(1, shares)
}

/** Mark a position against the model's current fair value, in cents. */
export function unrealised(position: Position, fair: number): number {
  const markPrice = fair * 100
  return position.side === 'buy'
    ? (markPrice - position.avgPrice) * position.shares
    : (position.avgPrice - markPrice) * position.shares
}

/** Cents as a signed amount of money. One rule, so two panels cannot disagree. */
export const signedMoney = (cents: number) =>
  `${cents >= 0 ? '+' : '−'}$${Math.abs(cents / 100).toFixed(2)}`

export function exposure(portfolio: Portfolio): number {
  return portfolio.positions.reduce(
    (a, p) => a + (p.side === 'buy' ? p.avgPrice : 100 - p.avgPrice) * p.shares,
    0,
  )
}
