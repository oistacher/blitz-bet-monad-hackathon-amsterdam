import { useMemo, useState } from 'react'
import type { DemoGame, LiveGame, Lobby as LobbyData, Player } from '../hooks/useLobby'
import { Avatar } from './Avatar'
import { buildBook, type Book } from '../lib/book'
import type { Outcome } from '../lib/markets'
import type { Portfolio } from '../lib/portfolio'
import { winnerMarket } from '../lib/winner'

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

/** A game qualifies on the higher of the two ratings. */
const strengthOf = (e: Entry) => Math.max(e.white.rating ?? 0, e.black.rating ?? 0)

type CardSize = 'sm' | 'md' | 'lg'

/** How many games get the double-width treatment, at most. */
const FEATURED = 2

/**
 * How much of the index one game is worth.
 *
 * A grid of forty identical cards says every game on it is equally worth your
 * attention, which is the one thing the list knows to be false: a 2600 blitz
 * game and a pair of 1400s are not the same market, and the reader should not
 * have to read four ratings to work out which is which. So the strong game
 * takes two columns and sets its type large, the club game stays small, and
 * the sort runs the same way — size and position saying the same thing rather
 * than competing.
 *
 * The band cuts are the ones in the filter above, deliberately: the page
 * should not hold two different opinions about where "strong" starts. But the
 * top size is capped by *rank* as well, because lichess TV is a shelf of
 * titled players and a rating rule alone made every card on the index a
 * headline — which is a grid of identical cards again, only louder.
 */
function sizeOf(entry: Entry, rank: number): CardSize {
  const rating = strengthOf(entry)
  if (rating >= 2400 && rank < FEATURED) return 'lg'
  if (rating >= 2000) return 'md'
  return 'sm'
}

export interface LobbyBet {
  gameId: string
  gameLabel: string
  outcome: Outcome
  book: Book
}

export interface LobbyProps {
  lobby: LobbyData
  query: string
  portfolio: Portfolio
  onOpen: (source: 'live' | 'demo', id: string) => void
  onBet: (bet: LobbyBet) => void
}

export function Lobby({ lobby, query, portfolio, onOpen, onBet }: LobbyProps) {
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
    const kept = entries.filter((e) => {
      if (filter !== 'all' && e.speed !== filter) return false
      if (source !== 'all' && e.source !== source) return false
      if (q && !`${e.white.name} ${e.black.name} ${e.event ?? ''}`.toLowerCase().includes(q)) {
        return false
      }
      // A game qualifies on the higher of the two ratings: a 2600 playing a
      // 1900 belongs in the master band, not the club one.
      const best = strengthOf(e)
      return best === 0 ? band === 'any' : bandTest(best)
    })
    // Strongest first. The sort is stable, so games that tie on rating keep
    // the order they arrived in — live before replay.
    return kept.sort((a, b) => strengthOf(b) - strengthOf(a))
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
          {shown.map((e, rank) => (
            <GameCard
              key={`${e.source}-${e.id}`}
              entry={e}
              size={sizeOf(e, rank)}
              portfolio={portfolio}
              onOpen={onOpen}
              onBet={onBet}
            />
          ))}
        </ul>
      )}
    </main>
  )
}

/**
 * A market card: who is playing, what the result is worth, and the two buttons
 * that take the bet.
 *
 * It used to draw three probability rails, one per outcome, which is a chart —
 * and a chart of three numbers, on a card you are meant to read in half a
 * second, forty at a time. What a reader wants off this card is one number:
 * how likely the favourite is. The rest of the distribution is a click away on
 * the game page, where there is room to price it properly.
 *
 * The price here is the opening line only — a rating prior with no board in
 * it, because the lobby is not streaming forty games at once. Open the game
 * and the same market reprices on the material actually on the board.
 */
function GameCard({
  entry,
  size,
  portfolio,
  onOpen,
  onBet,
}: {
  entry: Entry
  size: CardSize
  portfolio: Portfolio
  onOpen: LobbyProps['onOpen']
  onBet: LobbyProps['onBet']
}) {
  const gameId = `${entry.source}:${entry.id}`
  const gameLabel = `${entry.white.name} vs ${entry.black.name}`

  // Labelled White and Black rather than by handle: the names are already the
  // title of the card, and they are what a position on the board is called.
  const [white, , black] = winnerMarket({
    whiteRating: entry.white.rating,
    blackRating: entry.black.rating,
    speed: entry.speed,
    material: 0,
  })

  // Seeded on the game id, so a card's quotes do not shuffle on every render.
  const books = {
    w: buildBook(white.id, white.fair, entry.id),
    b: buildBook(black.id, black.fair, entry.id),
  }

  const leader = white.fair >= black.fair ? white : black
  const leaderKey = leader === white ? 'w' : 'b'

  const held = portfolio.positions.filter((p) => p.gameId === gameId)
  const face = size === 'lg' ? 30 : size === 'md' ? 24 : 20

  const side = (outcome: Outcome, book: Book, key: 'w' | 'b', name: string) => (
    <button
      type="button"
      className={`bet bet--${key}`}
      onClick={() => onBet({ gameId, gameLabel, outcome, book })}
      title={`Buy ${name} at ${book.bestAsk}¢`}
    >
      <span className={`bet__dot bet__dot--${key}`} aria-hidden="true" />
      <span className="bet__who">{outcome.label}</span>
      <span className="bet__cents">{book.bestAsk}¢</span>
    </button>
  )

  return (
    <li className={`card card--${size}`}>
      <button
        type="button"
        className="card__face"
        onClick={() => onOpen(entry.source, entry.id)}
      >
        <span className="card__head">
          <span className="card__speed">{entry.speed}</span>
          <span className={`card__state card__state--${entry.source}`}>
            {entry.source === 'live' ? 'live' : 'replay'}
          </span>
        </span>

        <span className="card__body">
          <span className="card__ids" aria-hidden="true">
            <Avatar name={entry.white.name} size={face} />
            <Avatar name={entry.black.name} size={face} />
          </span>

          <span className="card__who">
            <span className="card__title">
              {label(entry.white)} <em>vs</em> {label(entry.black)}
            </span>
            {size === 'lg' && (
              <span className="card__ratings">
                {entry.white.rating ?? '—'} <em>vs</em> {entry.black.rating ?? '—'}
                {entry.event && <> · {entry.event}</>}
              </span>
            )}
          </span>

          <span className="card__chance">
            <span className="card__pct">
              {Math.round(leader.fair * 100)}<em>%</em>
            </span>
            <span className="card__lead">
              <span className={`bet__dot bet__dot--${leaderKey}`} aria-hidden="true" />
              {leader.label}
            </span>
          </span>
        </span>
      </button>

      <div className="card__bets">
        {side(white, books.w, 'w', entry.white.name)}
        {side(black, books.b, 'b', entry.black.name)}
      </div>

      {held.length > 0 && (
        <p className="card__held">
          <span className="card__you">you</span>
          {/* Two lines at most: the cards in a row share a height, so one that
              grew a list would drag its whole row taller. */}
          {held.slice(0, 2).map((p) => (
            <span key={`${p.outcomeId}-${p.side}`} className="card__holding">
              {p.shares} × {p.label} @ {p.avgPrice.toFixed(0)}¢
            </span>
          ))}
          {held.length > 2 && <span className="card__holding">+{held.length - 2}</span>}
        </p>
      )}
    </li>
  )
}
