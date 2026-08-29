import { formatClock, useTickingClock } from '../hooks/useClock'
import type { GameState } from '../hooks/useGameStream'

export interface GamePanelProps {
  game: GameState
  orientation: 'w' | 'b'
  turn: 'w' | 'b'
  material: number
  onFlip: () => void
}

function PlayerRow({
  side,
  game,
  turn,
  material,
}: {
  side: 'w' | 'b'
  game: GameState
  turn: 'w' | 'b'
  material: number
}) {
  const player = side === 'w' ? game.meta?.white : game.meta?.black
  const running = turn === side && game.status === 'live'
  const clock = useTickingClock(
    side === 'w' ? game.clock.w : game.clock.b,
    game.clockStampedAt,
    running,
  )
  const advantage = side === 'w' ? material : -material

  return (
    <div className={`player player--${side}${running ? ' player--active' : ''}`}>
      <span className={`player__dot player__dot--${side}`} aria-hidden="true" />
      <span className="player__name">
        {player?.title && <span className="player__title">{player.title}</span>}
        {player?.name ?? (side === 'w' ? 'White' : 'Black')}
      </span>
      {player?.rating != null && <span className="player__rating">{player.rating}</span>}
      {advantage > 0 && <span className="player__material">+{advantage}</span>}
      <span className={`player__clock${clock !== null && clock < 10 ? ' player__clock--low' : ''}`}>
        {formatClock(clock)}
      </span>
    </div>
  )
}

/**
 * Everything around the board: both players with live clocks, the move list,
 * and the flip control. Ordered so the side at the bottom of the board is the
 * side at the bottom of the panel.
 */
export function GamePanel({ game, orientation, turn, material, onFlip }: GamePanelProps) {
  const top = orientation === 'w' ? 'b' : 'w'
  const bottom = orientation === 'w' ? 'w' : 'b'

  return (
    <>
      <div className="gamehead">
        <div className="gamehead__meta">
          <span className="gamehead__name">{game.meta?.name ?? 'No game selected'}</span>
          {game.meta?.event && <span className="gamehead__event">{game.meta.event}</span>}
        </div>
        <button type="button" className="ghost" onClick={onFlip} title="Flip the board">
          flip
        </button>
      </div>

      <PlayerRow side={top} game={game} turn={turn} material={material} />

      <MoveList history={game.history} result={game.result} status={game.status} />

      <PlayerRow side={bottom} game={game} turn={turn} material={material} />
    </>
  )
}

function MoveList({
  history,
  result,
  status,
}: {
  history: string[]
  result: string | null
  status: GameState['status']
}) {
  // Newest first: on a live feed the last move is the only one anyone reads,
  // and it should never require a scroll to reach.
  const pairs: { no: number; white?: string; black?: string }[] = []
  history.forEach((san, i) => {
    const no = Math.floor(i / 2) + 1
    const slot = pairs.find((p) => p.no === no) ?? (pairs.push({ no }), pairs[pairs.length - 1])
    if (i % 2 === 0) slot.white = san
    else slot.black = san
  })

  return (
    <div className="moves">
      {result && <span className="moves__result">{result}</span>}
      {!result && status === 'connecting' && <span className="moves__idle">connecting…</span>}
      {!result && history.length === 0 && status === 'live' && (
        <span className="moves__idle">waiting for the next move…</span>
      )}
      <ol className="moves__list">
        {pairs.slice(-14).map((p) => (
          <li key={p.no} className="moves__pair">
            <span className="moves__no">{p.no}.</span>
            <span className="moves__san">{p.white ?? ''}</span>
            <span className="moves__san">{p.black ?? ''}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
