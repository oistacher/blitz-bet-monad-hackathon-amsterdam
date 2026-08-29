import { useMemo, useState } from 'react'
import type { DemoGame, LiveGame, Lobby as LobbyData, Player } from '../hooks/useLobby'
import { Avatar } from './Avatar'
import { tone } from './Market'
import { winnerProbabilities } from '../lib/winner'

/** One row in the list, whatever it came from. */
interface Entry {
  source: 'live' | 'demo'
  id: string
  speed: string
  white: Player
  black: Player
  event: string | null
}

const ANON: Player = { name: 'Anonymous', title: null, rating: null }

/**
 * Lichess TV channels are a mix of time controls and variants, and the ones
 * we can price are the time controls. Anything else keeps its own name and
 * sorts to the end rather than being hidden — a chess960 game is still a
 * game, and the piece markets price it exactly the same.
 */
const SPEED_ORDER = ['bullet', 'blitz', 'rapid', 'classical']

function fromLive(g: LiveGame): Entry {
  const featured: Player = { name: g.name, title: g.title, rating: g.rating }
  // Before the server enriches the entry we only know the featured player, so
  // put them on their own side and leave the opponent unknown rather than
  // inventing one.
  const white = g.white ?? (g.color === 'white' ? featured : ANON)
  const black = g.black ?? (g.color === 'white' ? ANON : featured)
  return { source: 'live', id: g.id, speed: g.speed || g.channel, white, black, event: null }
}

const fromDemo = (g: DemoGame): Entry => ({
  source: 'demo',
  id: g.id,
  speed: g.speed,
  white: g.white,
  black: g.black,
  event: g.event,
})

const label = (p: Player) => (p.title ? `${p.title} ${p.name}` : p.name)

/** Rating bands, so "who can I actually read" is one click. */
const BANDS = [
  { id: 'any', label: 'Any rating', test: () => true },
  { id: 'club', label: 'Under 2000', test: (r: number) => r < 2000 },
  { id: 'strong', label: '2000–2400', test: (r: number) => r >= 2000 && r < 2400 },
  { id: 'master', label: '2400+', test: (r: number) => r >= 2400 },
]

export interface LobbyProps {
  lobby: LobbyData
  query: string
  onOpen: (source: 'live' | 'demo', id: string) => void
}

export function Lobby({ lobby, query, onOpen }: LobbyProps) {
  const [filter, setFilter] = useState('all')
  const [band, setBand] = useState('any')
  const [source, setSource] = useState('all')

  const entries = useMemo(() => {
    // The same game shows on more than one TV channel — a strong bullet game
    // is on both "bullet" and "best" — so it would otherwise appear twice.
    // Keep the copy whose channel names the time control, since "best" and
    // "bot" say nothing about how fast the game is.
    const byId = new Map<string, Entry>()
    for (const g of lobby.live) {
      const entry = fromLive(g)
      const held = byId.get(entry.id)
      if (!held || (SPEED_ORDER.includes(entry.speed) && !SPEED_ORDER.includes(held.speed))) {
        byId.set(entry.id, entry)
      }
    }
    return [...byId.values(), ...lobby.demo.map(fromDemo)]
  }, [lobby])

  const speeds = useMemo(() => {
    const seen = [...new Set(entries.map((e) => e.speed))]
    const known = SPEED_ORDER.filter((s) => seen.includes(s))
    const rest = seen.filter((s) => !SPEED_ORDER.includes(s)).sort()
    return [...known, ...rest]
  }, [entries])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const bandTest = BANDS.find((b) => b.id === band)?.test ?? (() => true)
    return entries.filter((e) => {
      if (filter !== 'all' && e.speed !== filter) return false
      if (source !== 'all' && e.source !== source) return false
      if (q && !`${e.white.name} ${e.black.name} ${e.event ?? ''}`.toLowerCase().includes(q)) {
        return false
      }
      // A game qualifies on the higher of the two ratings: a 2600 playing a
      // 1900 belongs in the master band, not the club one.
      const best = Math.max(e.white.rating ?? 0, e.black.rating ?? 0)
      return best === 0 ? band === 'any' : bandTest(best)
    })
  }, [entries, filter, band, source, query])

  return (
    <main className="lobby">
      <nav className="tabs" aria-label="Time control">
        <button
          type="button"
          className={`tab${filter === 'all' ? ' tab--on' : ''}`}
          onClick={() => setFilter('all')}
        >
          All <span className="tab__count">{entries.length}</span>
        </button>
        {speeds.map((s) => (
          <button
            key={s}
            type="button"
            className={`tab${filter === s ? ' tab--on' : ''}`}
            onClick={() => setFilter(s)}
          >
            {s}
            <span className="tab__count">{entries.filter((e) => e.speed === s).length}</span>
          </button>
        ))}
      </nav>

      <div className="filters">
        <select
          className="select"
          value={band}
          onChange={(e) => setBand(e.target.value)}
          aria-label="Rating"
        >
          {BANDS.map((b) => (
            <option key={b.id} value={b.id}>{b.label}</option>
          ))}
        </select>

        <select
          className="select"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          aria-label="Source"
        >
          <option value="all">Live and replays</option>
          <option value="live">Live only</option>
          <option value="demo">Replays only</option>
        </select>

        <span className="filters__count">{shown.length} of {entries.length}</span>
      </div>

      {lobby.liveError && (
        <p className="lobby__notice">
          <strong>Live feed unavailable.</strong> {lobby.liveError} — showing bundled replays.
        </p>
      )}

      {lobby.loading ? (
        <p className="lobby__empty">Loading markets…</p>
      ) : shown.length === 0 ? (
        <p className="lobby__empty">Nothing matches those filters.</p>
      ) : (
        <ul className="cards">
          {shown.map((e) => (
            <GameCard key={`${e.source}-${e.id}`} entry={e} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </main>
  )
}

/**
 * A market card: who is playing, and what the result is worth right now.
 *
 * The price here is the opening line only — a rating prior with no board in
 * it, because the lobby is not streaming forty games at once. Open the game
 * and the same market reprices on the material actually on the board.
 */
function GameCard({ entry, onOpen }: { entry: Entry; onOpen: LobbyProps['onOpen'] }) {
  const p = winnerProbabilities({
    whiteRating: entry.white.rating,
    blackRating: entry.black.rating,
    speed: entry.speed,
    material: 0,
  })

  const rows = [
    { key: 'w', name: label(entry.white), rating: entry.white.rating, value: p.white, face: entry.white.name },
    { key: 'd', name: 'Draw', rating: null, value: p.draw, face: null },
    { key: 'b', name: label(entry.black), rating: entry.black.rating, value: p.black, face: entry.black.name },
  ]

  return (
    <li className="card">
      <button type="button" className="card__face" onClick={() => onOpen(entry.source, entry.id)}>
        <span className="card__head">
          <span className="card__speed">{entry.speed}</span>
          <span className={`card__state card__state--${entry.source}`}>
            {entry.source === 'live' ? 'live' : 'replay'}
          </span>
        </span>

        <span className="card__title">
          {label(entry.white)} <em>vs</em> {label(entry.black)}
        </span>

        <span className="card__rows">
          {rows.map((r) => (
            <span key={r.key} className="row">
              <span className="row__name">
                {r.face ? <Avatar name={r.face} size={20} /> : <span className="row__gap" />}
                {r.name}
                {r.rating != null && <span className="row__rating">{r.rating}</span>}
              </span>
              <span className="row__track" aria-hidden="true">
                <span
                  className={`row__fill row__fill--${tone(r.value)}`}
                  style={{ width: `${r.value * 100}%` }}
                />
              </span>
              <span className={`row__pct pct--${tone(r.value)}`}>
                {Math.round(r.value * 100)}<em>%</em>
              </span>
            </span>
          ))}
        </span>
      </button>
    </li>
  )
}
