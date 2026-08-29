import type { ReactNode } from 'react'
import { exposure, type Portfolio } from '../lib/portfolio'
import { Stake } from './Stake'

export interface Category {
  id: string
  label: string
  /** Live count, or null for a sport we do not carry yet. */
  count: number | null
}

export interface HeaderProps {
  portfolio: Portfolio
  /** The ticket every buy on the page is sized from. */
  stake: { value: number; onChange: (cents: number) => void }
  onHome: () => void
  search?: { value: string; onChange: (v: string) => void }
  categories?: { items: Category[]; active: string; onSelect: (id: string) => void }
  /** The on-chain corner: connect button, wallet identity, claims. */
  chain?: ReactNode
  children?: ReactNode
}

/**
 * The bar across every route.
 *
 * Two rows, the way a market index wants them: identity, search, money and the
 * ticket every bet is sized from on the first; what you are browsing on the
 * second. The second row only exists on the index — inside a game there is
 * nothing left to browse, so the bar collapses to one row and the space goes
 * back to the board.
 */
export function Header({ portfolio, stake, onHome, search, categories, chain, children }: HeaderProps) {
  return (
    <header className="topbar">
      <div className="topbar__row">
        <button type="button" className="brand" onClick={onHome} title="All markets">
          <span className="brand__mark" aria-hidden="true" />
          <span className="brand__name">GAMBIT</span>
        </button>

        <div className="topbar__mid">
          {search ? (
            <label className="search">
              <SearchIcon />
              <input
                className="search__input"
                type="text"
                value={search.value}
                onChange={(e) => search.onChange(e.target.value)}
                placeholder="Search players, markets…"
                aria-label="Search markets"
              />
              {search.value && (
                <button
                  type="button"
                  className="search__clear"
                  onClick={() => search.onChange('')}
                  aria-label="Clear search"
                >
                  ×
                </button>
              )}
            </label>
          ) : (
            children
          )}
        </div>

        <div className="topbar__state">
          {search && children}
          {chain}
          <span className="wallet">
            <span className="wallet__label">balance</span>
            <span className="wallet__value">${(portfolio.cash / 100).toFixed(2)}</span>
          </span>
          <span className="wallet">
            <span className="wallet__label">at risk</span>
            <span className="wallet__value">${(exposure(portfolio) / 100).toFixed(2)}</span>
          </span>
          <Stake value={stake.value} onChange={stake.onChange} />
        </div>
      </div>

      {categories && (
        <nav className="topbar__cats" aria-label="Sport">
          {categories.items.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`cat${categories.active === c.id ? ' cat--on' : ''}${
                c.count === null ? ' cat--soon' : ''
              }`}
              onClick={() => categories.onSelect(c.id)}
            >
              {c.label}
              {c.count !== null && <span className="cat__count">{c.count}</span>}
            </button>
          ))}
        </nav>
      )}
    </header>
  )
}

function SearchIcon() {
  return (
    <svg className="search__icon" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
      <circle cx="8" cy="8" r="5.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M12.2 12.2 L16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}
