import type { Book } from '../lib/book'
import { formatSize } from '../lib/book'

export interface OrderBookProps {
  book: Book
  fair: number
  levels?: number
  onHit?: (side: 'buy' | 'sell', price: number) => void
}

/**
 * Asks descending above, bids descending below, the spread on the spine
 * between them — the arrangement every venue uses, because the touch ends up
 * adjacent and your eye only has to travel to one place.
 *
 * Depth is the row background rather than a separate column, so size is legible
 * peripherally without spending horizontal space on a bar chart.
 */
export function OrderBook({ book, fair, levels = 4, onHit }: OrderBookProps) {
  const asks = book.asks.slice(0, levels)
  const bids = book.bids.slice(0, levels)
  const maxCumulative = Math.max(
    asks.at(-1)?.cumulative ?? 1,
    bids.at(-1)?.cumulative ?? 1,
  )
  const fairCents = fair * 100

  const row = (level: (typeof asks)[number], side: 'ask' | 'bid') => (
    <button
      key={`${side}-${level.price}`}
      type="button"
      className={`book__row book__row--${side}`}
      style={{ '--depth': `${(level.cumulative / maxCumulative) * 100}%` } as React.CSSProperties}
      onClick={() => onHit?.(side === 'ask' ? 'buy' : 'sell', level.price)}
      title={`${side === 'ask' ? 'Buy' : 'Sell'} ${formatSize(level.size)} at ${level.price}¢`}
    >
      <span className="book__price">{level.price}</span>
      <span className="book__size">{formatSize(level.size)}</span>
      <span className="book__cum">{formatSize(level.cumulative)}</span>
    </button>
  )

  return (
    <div className="book">
      <div className="book__head">
        <span>price</span>
        <span>size</span>
        <span>total</span>
      </div>
      <div className="book__side book__side--asks">{[...asks].reverse().map((l) => row(l, 'ask'))}</div>
      <div className="book__spine">
        <span className="book__mid">{book.mid.toFixed(1)}</span>
        <span className="book__spread">spread {book.spread}¢</span>
        <span className="book__fair" title="Model fair value">
          fair {fairCents.toFixed(1)}
        </span>
      </div>
      <div className="book__side book__side--bids">{bids.map((l) => row(l, 'bid'))}</div>
    </div>
  )
}
