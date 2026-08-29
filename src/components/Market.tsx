import { useMemo, useState, type ReactNode } from 'react'
import type { Outcome } from '../lib/markets'
import { buildBook, edgeOf, largestRemainder, overround, type Book } from '../lib/book'
import { OrderBook } from './OrderBook'
import { EdgeMeter } from './EdgeMeter'

/**
 * One colour scale for every probability on screen.
 *
 * A percentage means the same thing in the capture bar as it does in a piece
 * row, so it should be the same colour in both — the reader learns the scale
 * once and then reads every number on the page without a legend. Bands rather
 * than a gradient, because the eye cannot resolve a continuous hue ramp into a
 * value anyway, and three states is what the number is actually saying:
 * likely, live, unlikely.
 *
 * The bands are set for six-way markets as much as for binaries: split six
 * ways, a leading outcome sits near 40%, so a midpoint threshold would paint
 * every piece red and say nothing.
 */
export function tone(p: number): 'high' | 'mid' | 'low' {
  if (p >= 0.5) return 'high'
  if (p >= 0.2) return 'mid'
  return 'low'
}

export interface MarketProps {
  id: string
  title: string
  question: string
  outcomes: Outcome[]
  /** Changes whenever the position does; seeds the book so sizes stay stable. */
  epoch: string
  ply: number
  renderLabel?: (outcome: Outcome) => ReactNode
  toolbar?: ReactNode
  note?: ReactNode
  provisional?: boolean
  onTrade: (args: { marketId: string; outcome: Outcome; side: 'buy' | 'sell'; book: Book }) => void
  onHover?: (squares: string[] | null) => void
}

/**
 * One market card.
 *
 * The edge readout is always on screen — it is the thing the whole page exists
 * to show — while the depth ladder is behind a toggle. Three markets each
 * carrying a permanently expanded book runs to about two viewports, which
 * means the third market is never seen; three markets carrying a permanent
 * edge strip fit in one.
 */
export function Market({
  id,
  title,
  question,
  outcomes,
  epoch,
  renderLabel,
  toolbar,
  note,
  provisional,
  onTrade,
  onHover,
}: MarketProps) {
  const [selected, setSelected] = useState<string | null>(null)
  const [showBook, setShowBook] = useState(false)

  const books = useMemo(() => {
    const map = new Map<string, Book>()
    for (const o of outcomes) map.set(o.id, buildBook(o.id, o.fair, epoch))
    return map
  }, [outcomes, epoch])

  const percents = useMemo(() => largestRemainder(outcomes.map((o) => o.fair)), [outcomes])

  // Largest-remainder keeps the column summing to 100, but a live outcome that
  // rounds to zero must not read as impossible.
  const showPct = (i: number) => {
    const rounded = percents[i]
    if (rounded === 0 && outcomes[i].fair > 0) return '<1%'
    if (rounded === 100 && outcomes[i].fair < 1) return '>99%'
    return `${rounded}%`
  }

  const leader = outcomes.reduce<Outcome | null>(
    (best, o) => (!best || o.fair > best.fair ? o : best),
    null,
  )
  const active = (selected && outcomes.some((o) => o.id === selected) ? selected : null) ?? leader?.id ?? null
  const activeOutcome = outcomes.find((o) => o.id === active) ?? null
  const activeBook = active ? books.get(active) : undefined
  const cut = outcomes.length > 1 ? overround([...books.values()]) : 0

  if (outcomes.length === 0) {
    return (
      <section className="market market--empty">
        <header className="market__head">
          <div className="market__heading">
            <h2 className="market__title">{title}</h2>
            <p className="market__question">{question}</p>
          </div>
        </header>
        <p className="market__void">Settled — no market while the game is over.</p>
      </section>
    )
  }

  return (
    <section className="market" aria-labelledby={`${id}-title`}>
      <header className="market__head">
        <div className="market__heading">
          <h2 className="market__title" id={`${id}-title`}>{title}</h2>
          <p className="market__question">{question}</p>
        </div>
        {toolbar}
      </header>

      <ol className="market__outcomes">
        {outcomes.map((outcome, i) => {
          const book = books.get(outcome.id)!
          const edge = edgeOf(outcome.fair, book)
          const isActive = outcome.id === active
          return (
            <li
              key={outcome.id}
              className={`outcome${isActive ? ' outcome--active' : ''}`}
              onMouseEnter={() => onHover?.(outcome.squares ?? null)}
              onMouseLeave={() => onHover?.(null)}
            >
              <button
                type="button"
                className="outcome__main"
                onClick={() => setSelected(outcome.id)}
                aria-pressed={isActive}
              >
                <span className="outcome__label">
                  {renderLabel ? renderLabel(outcome) : outcome.label}
                </span>
                <span className="outcome__bar" aria-hidden="true">
                  <span
                    className={`outcome__fill outcome__fill--${tone(outcome.fair)}`}
                    style={{ width: `${outcome.fair * 100}%` }}
                  />
                </span>
                <span className={`outcome__pct outcome__pct--${tone(outcome.fair)}`}>
                  {showPct(i)}
                </span>
                <span className={`outcome__edge outcome__edge--${edge.side}`}>
                  {edge.side === 'none' ? '' : `${edge.side === 'buy' ? '+' : '−'}${edge.cents.toFixed(1)}`}
                </span>
              </button>
              <span className="outcome__quotes">
                <button
                  type="button"
                  className="quote quote--sell"
                  onClick={() => onTrade({ marketId: id, outcome, side: 'sell', book })}
                  title={`Sell 100 at ${book.bestBid}¢`}
                >
                  {book.bestBid}
                </button>
                <button
                  type="button"
                  className="quote quote--buy"
                  onClick={() => onTrade({ marketId: id, outcome, side: 'buy', book })}
                  title={`Buy 100 at ${book.bestAsk}¢`}
                >
                  {book.bestAsk}
                </button>
              </span>
            </li>
          )
        })}
      </ol>

      {activeOutcome && activeBook && (
        <div className="market__detail">
          <div className="market__detail-head">
            <span className="market__detail-for">
              {renderLabel ? renderLabel(activeOutcome) : activeOutcome.label}
            </span>
            <span className="market__detail-tools">
              {outcomes.length > 1 && (
                <span className="market__overround" title="Cost of buying every outcome, minus 100¢">
                  overround {cut >= 0 ? '+' : ''}{cut.toFixed(1)}¢
                </span>
              )}
              <button
                type="button"
                className="ghost ghost--sm"
                onClick={() => setShowBook((v) => !v)}
                aria-expanded={showBook}
              >
                {showBook ? 'hide book' : 'book'}
              </button>
            </span>
          </div>

          <EdgeMeter
            book={activeBook}
            fair={activeOutcome.fair}
            edge={edgeOf(activeOutcome.fair, activeBook)}
            provisional={provisional}
          />

          {showBook && (
            <OrderBook
              book={activeBook}
              fair={activeOutcome.fair}
              onHit={(side) => onTrade({ marketId: id, outcome: activeOutcome, side, book: activeBook })}
            />
          )}
        </div>
      )}

      {note && <p className="market__note">{note}</p>}
    </section>
  )
}
