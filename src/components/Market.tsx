import { useMemo, type ReactNode } from 'react'
import type { Outcome } from '../lib/markets'
import { buildBook, largestRemainder, type Book } from '../lib/book'

export type MarketVariant = 'line' | 'dial'

/**
 * One colour scale for every probability on screen.
 *
 * A percentage means the same thing in the capture bar as it does in a piece
 * ring, so it should be the same colour in both — the reader learns the scale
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
  /** The card in one line. It is the only prose on the card. */
  question: string
  outcomes: Outcome[]
  /** Changes whenever the position does; seeds the book so sizes stay stable. */
  epoch: string
  variant: MarketVariant
  /** Dial only. Six pieces read as two columns of three; four buckets as four. */
  columns?: number
  renderGlyph?: (outcome: Outcome) => ReactNode
  onTrade: (args: { marketId: string; outcome: Outcome; side: 'buy' | 'sell'; book: Book }) => void
  onHover?: (squares: string[] | null) => void
}

/**
 * One market: a question and the price of each answer.
 *
 * Everything that was not one of those two things is gone. A binary market
 * used to be drawn as two boxes each carrying its own percentage, which is
 * the same fact printed twice — Yes at 1% *is* No at 99% — inside two frames
 * that made it look like two separate decisions. It is now a single bar: the
 * two names sit at the ends where they belong and the split is the only
 * drawing on the card.
 *
 * The depth ladder, the overround readout and the fair-value verdict all came
 * off with it. They were a second UI stacked under the first, and the price
 * you pay is the number on the thing you click.
 */
export function Market({
  id,
  question,
  outcomes,
  epoch,
  variant,
  columns = 3,
  renderGlyph,
  onTrade,
  onHover,
}: MarketProps) {
  const books = useMemo(() => {
    const map = new Map<string, Book>()
    for (const o of outcomes) map.set(o.id, buildBook(o.id, o.fair, epoch))
    return map
  }, [outcomes, epoch])

  const percents = useMemo(() => largestRemainder(outcomes.map((o) => o.fair)), [outcomes])

  // Largest-remainder keeps the card summing to 100, but a live outcome that
  // rounds to zero must not read as impossible.
  const showPct = (i: number) => {
    const rounded = percents[i]
    if (rounded === 0 && outcomes[i].fair > 0) return '<1'
    if (rounded === 100 && outcomes[i].fair < 1) return '>99'
    return String(rounded)
  }

  const buy = (outcome: Outcome) => {
    const book = books.get(outcome.id)
    if (book) onTrade({ marketId: id, outcome, side: 'buy', book })
  }

  const head = <h2 className="market__question" id={`${id}-q`}>{question}</h2>

  // A finished game never reaches this branch any more — the page swaps the
  // rails for a settlement panel — so the only card with nothing in it is one
  // whose position the worker has not answered yet.
  if (outcomes.length === 0) {
    return (
      <section className="market market--empty">
        {head}
        <p className="market__void">pricing…</p>
      </section>
    )
  }

  if (variant === 'line') {
    const [yes, no] = outcomes
    const split = Math.min(96, Math.max(4, yes.fair * 100))
    return (
      <section className="market" aria-labelledby={`${id}-q`}>
        {head}
        <div className="line">
          <button
            type="button"
            className="line__end line__end--yes"
            onClick={() => buy(yes)}
            onMouseEnter={() => onHover?.(yes.squares ?? null)}
            onMouseLeave={() => onHover?.(null)}
            title={`Buy Yes at ${books.get(yes.id)?.bestAsk}¢`}
          >
            <span className="line__word">Yes</span>
            <span className="line__cents">{books.get(yes.id)?.bestAsk}¢</span>
          </button>

          <div className="line__gauge">
            <span className={`line__value line__value--${tone(yes.fair)}`} style={{ left: `${split}%` }}>
              {showPct(0)}<em>%</em>
            </span>
            <span className="line__track" aria-hidden="true">
              <span
                className={`line__fill line__fill--${tone(yes.fair)}`}
                style={{ width: `${split}%` }}
              />
            </span>
          </div>

          <button
            type="button"
            className="line__end line__end--no"
            onClick={() => buy(no)}
            title={`Buy No at ${books.get(no.id)?.bestAsk}¢`}
          >
            <span className="line__word">No</span>
            <span className="line__cents">{books.get(no.id)?.bestAsk}¢</span>
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="market" aria-labelledby={`${id}-q`}>
      {head}
      <ol className="dials" style={{ '--cols': columns } as React.CSSProperties}>
        {outcomes.map((outcome, i) => {
          const book = books.get(outcome.id)!
          const dead = outcome.fair <= 0
          return (
            <li
              key={outcome.id}
              className={`tile${dead ? ' tile--dead' : ''}`}
              onMouseEnter={() => onHover?.(outcome.squares ?? null)}
              onMouseLeave={() => onHover?.(null)}
            >
              <button
                type="button"
                className="tile__face"
                onClick={() => buy(outcome)}
                disabled={dead}
                title={dead ? 'No legal move' : `Buy ${outcome.label} at ${book.bestAsk}¢`}
              >
                <Dial value={outcome.fair}>
                  {renderGlyph ? (
                    renderGlyph(outcome)
                  ) : (
                    <span className={`dial__pct pct--${tone(outcome.fair)}`}>
                      {showPct(i)}<em>%</em>
                    </span>
                  )}
                </Dial>
                <span className="tile__label">
                  {renderGlyph && (
                    <span className={`tile__pct pct--${tone(outcome.fair)}`}>
                      {showPct(i)}<em>%</em>
                    </span>
                  )}
                  <span className="tile__name">{outcome.label}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/**
 * A ring rather than a bar.
 *
 * Six bars stacked down a column all start at the same left edge, so the eye
 * reads them as one chart and the small ones vanish into it. Six rings are six
 * objects; each carries its own share around a closed loop, which is legible
 * at 2% as well as at 60%, and the middle is free for the thing being priced.
 */
function Dial({ value, children }: { value: number; children?: ReactNode }) {
  const R = 26
  const C = 2 * Math.PI * R
  const band = tone(value)
  return (
    <span className="dial">
      <svg className="dial__svg" viewBox="0 0 64 64" aria-hidden="true">
        <circle className="dial__track" cx="32" cy="32" r={R} />
        <circle
          className={`dial__arc dial__arc--${band}`}
          cx="32"
          cy="32"
          r={R}
          strokeDasharray={`${C * Math.min(1, Math.max(0, value))} ${C}`}
        />
      </svg>
      <span className="dial__centre">{children}</span>
    </span>
  )
}
