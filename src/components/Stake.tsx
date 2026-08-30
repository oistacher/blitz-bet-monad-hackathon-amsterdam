import { useState } from 'react'

/**
 * How much goes on the next bet.
 *
 * Every click on this app used to buy a fixed hundred shares, which is a
 * different amount of money on every market — a hundred shares of a 4¢ tail is
 * four dollars, and a hundred of an 89¢ favourite is eighty-nine. Nobody sizes
 * a bet that way. The ticket is cash, it lives in the bar so it is the same
 * control on the index and inside a game, and it is set once and then forgotten
 * about: the point of putting it up here rather than on every card is that
 * betting stays one click.
 *
 * The presets are the sizes anyone actually reaches for. They set the stake
 * rather than adding to it — an increment button is a fine thing on a trade
 * ticket you are already looking at, and a bad one on a control you glance at
 * between bets and expect to still say what you left it saying.
 */

const PRESETS = [5_00, 25_00, 100_00]
const MAX_DOLLARS = 9999

export interface StakeProps {
  /** Cents. */
  value: number
  onChange: (cents: number) => void
}

export function Stake({ value, onChange }: StakeProps) {
  // While the field has focus it is a string, so a half-typed "2" on the way to
  // "25" is not snapped back to $2 under the cursor.
  const [draft, setDraft] = useState<string | null>(null)
  const text = draft ?? String(Math.round(value / 100))

  const commit = () => {
    const dollars = Number(text)
    setDraft(null)
    if (!Number.isFinite(dollars) || dollars <= 0) return
    onChange(Math.min(MAX_DOLLARS, Math.round(dollars)) * 100)
  }

  return (
    <div className="stake">
      <span className="stake__label">bet</span>

      <span className="stake__field">
        <span className="stake__unit" aria-hidden="true">$</span>
        <input
          className="stake__input"
          type="text"
          inputMode="numeric"
          aria-label="Stake per bet, in dollars"
          value={text}
          style={{ width: `${Math.max(1, text.length)}ch` }}
          onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </span>

      <span className="stake__presets">
        {PRESETS.map((cents) => (
          <button
            key={cents}
            type="button"
            className={`stake__preset${value === cents ? ' stake__preset--on' : ''}`}
            onClick={() => {
              setDraft(null)
              onChange(cents)
            }}
          >
            {cents / 100}
          </button>
        ))}
      </span>
    </div>
  )
}
