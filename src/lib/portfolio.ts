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

export const STARTING_CASH = 1000_00 // cents

export const emptyPortfolio = (): Portfolio => ({ cash: STARTING_CASH, positions: [] })

export interface TradeRequest {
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
  // Only merge into a position that settles on the same ply — otherwise two
  // bets on the same outcome from different moves would average into one that
  // resolves against the wrong board.
  const existing = portfolio.positions.find(
    (p) => p.outcomeId === req.outcomeId && p.side === req.side && p.settlesAtPly === settles,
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

/** Mark a position against the model's current fair value, in cents. */
export function unrealised(position: Position, fair: number): number {
  const markPrice = fair * 100
  return position.side === 'buy'
    ? (markPrice - position.avgPrice) * position.shares
    : (position.avgPrice - markPrice) * position.shares
}

export function exposure(portfolio: Portfolio): number {
  return portfolio.positions.reduce(
    (a, p) => a + (p.side === 'buy' ? p.avgPrice : 100 - p.avgPrice) * p.shares,
    0,
  )
}
