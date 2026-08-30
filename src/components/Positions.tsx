import { signedMoney as money, unrealised, type Portfolio } from '../lib/portfolio'
import type { Settled } from '../lib/settlement'
import { allOutcomes, type Pricing } from '../hooks/usePricing'

export interface PositionsProps {
  portfolio: Portfolio
  pricing: Pricing
  settled: Settled[]
  ply: number
}

/**
 * Open positions marked against the model, plus the settlement tape.
 *
 * Marking to the model rather than to the book is the only useful choice here:
 * the book is derived from the model, so marking to it would always read zero
 * and say nothing about whether the trade was any good.
 */
export function Positions({ portfolio, pricing, settled, ply }: PositionsProps) {
  if (portfolio.positions.length === 0 && settled.length === 0) return null

  const all = allOutcomes(pricing)
  const open = portfolio.positions.reduce((sum, p) => {
    const fair = all.find((o) => o.id === p.outcomeId)?.fair
    return fair === undefined ? sum : sum + unrealised(p, fair)
  }, 0)
  const realised = settled.reduce((a, s) => a + s.pnl, 0)

  return (
    <section className="positions">
      <header className="positions__head">
        <h2 className="positions__title">Positions</h2>
        {portfolio.positions.length > 0 && (
          <span className={`positions__pnl positions__pnl--${open >= 0 ? 'up' : 'down'}`}>
            {money(open)} open
          </span>
        )}
      </header>

      <ul className="positions__list">
        {portfolio.positions.map((p, i) => {
          const fair = all.find((o) => o.id === p.outcomeId)?.fair
          const pnl = fair === undefined ? null : unrealised(p, fair)
          const inPlies = p.settlesAtPly - ply
          return (
            <li key={`${p.outcomeId}-${p.settlesAtPly}-${i}`} className="position">
              <span className={`position__side position__side--${p.side}`}>{p.side}</span>
              <span className="position__label">{p.label}</span>
              <span className="position__size">{p.shares}</span>
              <span className="position__price">@{p.avgPrice.toFixed(1)}¢</span>
              <span className="position__when">
                {p.claim.kind === 'winner' ? 'at end' : inPlies <= 0 ? 'settling' : `${inPlies}p`}
              </span>
              <span
                className={`position__pnl position__pnl--${pnl === null ? 'flat' : pnl >= 0 ? 'up' : 'down'}`}
              >
                {pnl === null ? '—' : money(pnl)}
              </span>
            </li>
          )
        })}
      </ul>

      {settled.length > 0 && (
        <>
          <div className="positions__sub">
            <span>settled</span>
            <span className={`positions__pnl positions__pnl--${realised >= 0 ? 'up' : 'down'}`}>
              {money(realised)}
            </span>
          </div>
          <ul className="positions__list">
            {settled.map((s, i) => (
              <li key={`${s.position.outcomeId}-${s.atPly}-${i}`} className="settled">
                <span
                  className={`settled__mark settled__mark--${
                    s.voided ? 'void' : s.won ? 'won' : 'lost'
                  }`}
                >
                  {s.voided ? '·' : s.won ? '✓' : '✗'}
                </span>
                <span className="settled__label">
                  {s.position.side} {s.position.label}
                </span>
                <span className="settled__reason">{s.reason}</span>
                <span
                  className={`position__pnl position__pnl--${
                    s.voided ? 'flat' : s.pnl >= 0 ? 'up' : 'down'
                  }`}
                >
                  {s.voided ? 'void' : money(s.pnl)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
