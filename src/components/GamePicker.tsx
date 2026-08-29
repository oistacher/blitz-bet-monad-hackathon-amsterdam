import type { Lobby } from '../hooks/useLobby'

export interface GamePickerProps {
  lobby: Lobby
  value: string | null
  onChange: (path: string) => void
}

/**
 * One control for both sources. Live TV channels and bundled replays sit in
 * separate groups so nobody mistakes a replay for a live game — the label says
 * so, and the demo badge in the header says so again.
 */
export function GamePicker({ lobby, value, onChange }: GamePickerProps) {
  return (
    <label className="picker">
      <span className="picker__label">game</span>
      <select
        className="picker__select"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        disabled={lobby.loading}
      >
        {lobby.loading && <option value="">loading…</option>}
        {lobby.live.length > 0 && (
          <optgroup label="Lichess TV — live">
            {lobby.live.map((g) => (
              <option key={g.id} value={`/api/stream/game/${g.id}`}>
                {g.channel} · {g.title ? `${g.title} ` : ''}{g.name}
                {g.rating ? ` (${g.rating})` : ''}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label={lobby.live.length ? 'Replays' : 'Replays — live feed unavailable'}>
          {lobby.demo.map((g) => (
            <option key={g.id} value={`/api/stream/demo/${g.id}`}>
              {g.name} · {g.white.name}–{g.black.name}, {g.event}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  )
}
