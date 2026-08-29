import type { Book, Edge } from '../lib/book'

export interface EdgeMeterProps {
  book: Book
  fair: number
  edge: Edge
  /** Suppress the verdict while the model is still converging. */
  provisional?: boolean
}

/**
 * The перевес — the whole point of the screen.
 *
 * A 0–100¢ rail carries two marks: the quoted spread as a solid segment, and
 * the model's fair value as a needle. When the needle sits inside the segment
 * the market agrees with us and there is nothing to do. When it sits outside,
 * the gap between them *is* the edge, drawn as the coloured span, so "where is
 * the value" is answered by shape before you read a single number.
 */
export function EdgeMeter({ book, fair, edge, provisional }: EdgeMeterProps) {
  const fairCents = fair * 100
  const gapFrom = edge.side === 'buy' ? book.bestAsk : fairCents
  const gapTo = edge.side === 'buy' ? fairCents : book.bestBid

  return (
    <div className={`edge edge--${edge.side}${provisional ? ' edge--provisional' : ''}`}>
      <div className="edge__rail">
        <div
          className="edge__spread"
          style={{ left: `${book.bestBid}%`, width: `${Math.max(book.spread, 1)}%` }}
        />
        {edge.side !== 'none' && (
          <div
            className="edge__gap"
            style={{ left: `${Math.min(gapFrom, gapTo)}%`, width: `${Math.abs(gapTo - gapFrom)}%` }}
          />
        )}
        <div className="edge__needle" style={{ left: `${fairCents}%` }} />
      </div>
      <div className="edge__readout">
        {edge.side === 'none' ? (
          <span className="edge__verdict edge__verdict--flat">fairly priced</span>
        ) : (
          <>
            <span className="edge__verdict">{edge.side === 'buy' ? 'BUY' : 'SELL'}</span>
            <span className="edge__price">@ {edge.price}¢</span>
            <span className="edge__cents">+{edge.cents.toFixed(1)}¢</span>
            <span className="edge__ratio">{(edge.ratio * 100).toFixed(1)}% ROI</span>
          </>
        )}
      </div>
    </div>
  )
}
