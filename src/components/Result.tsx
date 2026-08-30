import type { GameState } from '../hooks/useGameStream'
import { signedMoney } from '../lib/portfolio'
import type { Settled } from '../lib/settlement'

export interface ResultProps {
  game: GameState
  /** Everything this game settled, newest first. */
  settled: Settled[]
  onHome: () => void
}

/**
 * What a finished game leaves behind.
 *
 * A game ending used to be reported by five markets each replacing itself with
 * the sentence "No market — the game is over", which is the same non-news
 * printed five times in the place where the prices were. The board is still
 * worth looking at — it holds the final position — so it keeps the left of the
 * screen, and everything the rails were saying collapses into one column that
 * answers the only two questions left: who won, and what did that do to me.
 *
 * The bets are listed rather than totalled alone, because "+$4.20" says nothing
 * about which read was the good one. Each line carries the claim and the thing
 * on the board that decided it.
 */
export function Result({ game, settled, onHome }: ResultProps) {
  const net = settled.reduce((a, s) => a + s.pnl, 0)
  // Most live games end in a resignation, and lichess reports that by closing
  // the stream rather than by naming a winner. So there are two endings to
  // draw: one the board decided, and one where the feed simply stopped. The
  // tick is only earned by the first — a grey seal on the second says the
  // difference without a paragraph explaining it.
  const decided = game.gameOver && game.winner !== null
  const won = game.winner
  const players = [
    { color: 'w' as const, player: game.meta?.white, fallback: 'White' },
    { color: 'b' as const, player: game.meta?.black, fallback: 'Black' },
  ]

  return (
    <aside className="result">
      <header className="result__head">
        <Seal decided={decided} />
        <h2 className="result__title">Game finished</h2>
        <p className="result__verdict">
          {game.result ?? 'The feed stopped sending this game — resigned, flagged or dropped.'}
        </p>
      </header>

      <ul className="result__players">
        {players.map(({ color, player, fallback }) => (
          <li key={color} className={`result__player${won === color ? ' result__player--won' : ''}`}>
            <span className={`rail__dot rail__dot--${color}`} aria-hidden="true" />
            <span className="result__name">{player?.name ?? fallback}</span>
            {player?.rating != null && <span className="result__rating">{player.rating}</span>}
            <span className="result__score">
              {won === null ? '—' : won === 'draw' ? '½' : won === color ? 'won' : 'lost'}
            </span>
          </li>
        ))}
      </ul>

      <div className="result__sub">
        <span>your bets</span>
        {settled.length > 0 && (
          <span className={`positions__pnl positions__pnl--${net >= 0 ? 'up' : 'down'}`}>
            {signedMoney(net)}
          </span>
        )}
      </div>

      {settled.length === 0 ? (
        <p className="result__none">Nothing was riding on this one.</p>
      ) : (
        <ul className="result__bets">
          {settled.map((s, i) => (
            <li key={`${s.position.outcomeId}-${s.atPly}-${i}`} className="result__bet">
              <span
                className={`settled__mark settled__mark--${
                  s.voided ? 'void' : s.won ? 'won' : 'lost'
                }`}
              >
                {s.voided ? '·' : s.won ? '✓' : '✗'}
              </span>
              <span className="result__claim">
                <span className="result__label">
                  {s.position.side} {s.position.label}
                  <span className="result__size">
                    {s.position.shares} @ {s.position.avgPrice.toFixed(0)}¢
                  </span>
                </span>
                <span className="result__reason">{s.reason}</span>
              </span>
              <span
                className={`position__pnl position__pnl--${
                  s.voided ? 'flat' : s.pnl >= 0 ? 'up' : 'down'
                }`}
              >
                {s.voided ? 'void' : signedMoney(s.pnl)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <button type="button" className="result__home" onClick={onHome}>
        Back to markets
      </button>
    </aside>
  )
}

/** The one green circle on the page that has earned being green. */
function Seal({ decided }: { decided: boolean }) {
  return (
    <svg
      className={`seal${decided ? '' : ' seal--open'}`}
      viewBox="0 0 48 48"
      width="48"
      height="48"
      aria-hidden="true"
    >
      <circle className="seal__ring" cx="24" cy="24" r="21" />
      {decided ? (
        <path className="seal__tick" d="M15 24.5 L21.5 31 L33 19" />
      ) : (
        <path className="seal__tick" d="M16 24 L32 24" />
      )}
    </svg>
  )
}
