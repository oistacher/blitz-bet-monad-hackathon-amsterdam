import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Chess, type PieceSymbol } from 'chess.js'
import { Board, materialBalance } from './components/Board'
import { Header, type Category } from './components/Header'
import { Lobby, type LobbyBet } from './components/Lobby'
import { Market } from './components/Market'
import { PieceGlyph } from './components/Pieces'
import { Positions } from './components/Positions'
import { Result } from './components/Result'
import { formatClock, useTickingClock } from './hooks/useClock'
import { useGameStream, type GameState } from './hooks/useGameStream'
import { useLobby } from './hooks/useLobby'
import { usePricing } from './hooks/usePricing'
import { parseGamePath, streamPathFor, useRoute } from './hooks/useRoute'

import { HORIZON_BUCKETS, type ColorMarkets } from './lib/markets'
import { winnerMarket } from './lib/winner'
import { emptyPortfolio, sharesForStake, trade, type Portfolio } from './lib/portfolio'
import { settleAll, settlesAtPly, voidOpen, type Claim, type Settled } from './lib/settlement'
import type { Book } from './lib/book'
import type { Outcome } from './lib/markets'
import { WalletPill, type ClaimableMarket } from './components/WalletPill'
import {
  STAKE_WEI,
  canonicalWon,
  deriveMarketId,
  enqueueCancel,
  enqueueResolve,
  marketPlyFor,
  placeViaWalletOracle,
  useWallet,
} from './lib/wallet'

const DEFAULT_STAKE = 10_00 // cents on every click, until the bar says otherwise

/** What a click on this outcome is actually a bet on. */
function claimFor(marketId: string, outcome: Outcome): Claim | null {
  const color = (outcome.meta?.color as 'w' | 'b') ?? 'w'
  const want = outcome.meta?.want === true
  if (marketId === 'winner') {
    return { kind: 'winner', want: (outcome.meta?.winner as 'w' | 'b' | 'draw') ?? 'draw' }
  }
  if (marketId.startsWith('capture')) return { kind: 'capture', want, color }
  if (marketId.startsWith('blunder')) return { kind: 'blunder', want, color }
  if (marketId.startsWith('piece')) {
    return { kind: 'piece', want: String(outcome.meta?.piece ?? 'p'), color }
  }
  const bucket = HORIZON_BUCKETS.find((b) => b.id === outcome.id)
  return bucket ? { kind: 'horizon', from: bucket.from, to: bucket.to } : null
}

/** One click on a price, from wherever on the app it was clicked. */
export interface BetRequest {
  gameId: string
  gameLabel: string
  marketId: string
  outcome: Outcome
  side: 'buy' | 'sell'
  book: Book
  ply: number
  /** 1 when the market is on the move about to be played, 2 when on the reply. */
  depth: 1 | 2
}

export function App() {
  const route = useRoute()
  const lobby = useLobby()
  const [portfolio, setPortfolio] = useState<Portfolio>(emptyPortfolio)
  const [orientation, setOrientation] = useState<'w' | 'b'>('w')
  const [toast, setToast] = useState<string | null>(null)
  const [settled, setSettled] = useState<Settled[]>([])
  const [query, setQuery] = useState('')
  const [sport, setSport] = useState('chess')
  const [stake, setStake] = useState(DEFAULT_STAKE)

  // The chain is a fire-and-forget mirror of the paper book: with a wallet
  // connected every fill also stakes real testnet wei on the same claim, every
  // settlement resolves that market, and winners queue up here to be claimed.
  // No wallet means paper only; a failed transaction never blocks a trade.
  const wallet = useWallet()
  const walletRef = useRef(wallet)
  walletRef.current = wallet
  const [claimable, setClaimable] = useState<ClaimableMarket[]>([])

  const onSettledChain = useCallback((closed: Settled[]) => {
    if (!walletRef.current.account) return
    const won: ClaimableMarket[] = []
    for (const s of closed) {
      const p = s.position
      const marketId = deriveMarketId(p.gameId, marketPlyFor(p.claim, p.openedAtPly, p.settlesAtPly), p.claim)
      if (s.voided) {
        // The board never answered, so the vault refunds instead of resolving.
        enqueueCancel(marketId)
        continue
      }
      enqueueResolve(marketId, canonicalWon(p.claim, p.side, s.won))
      if (s.won && !won.some((x) => x.marketId === marketId)) won.push({ marketId, label: p.label })
    }
    if (won.length > 0) {
      setClaimable((c) => [...won.filter((n) => !c.some((x) => x.marketId === n.marketId)), ...c])
    }
  }, [])

  const target = parseGamePath(route.path)

  // Only chess has a feed behind it. The rest are listed rather than hidden
  // because an empty shelf is information — it says what this is going to be,
  // and it is honest about what is not there yet.
  const categories: Category[] = [
    { id: 'chess', label: 'Chess', count: lobby.live.length + lobby.demo.length },
    { id: 'cs2', label: 'CS2', count: null },
    { id: 'dota2', label: 'Dota 2', count: null },
    { id: 'soccer', label: 'Soccer', count: null },
    { id: 'lol', label: 'LoL', count: null },
  ]

  /**
   * Take the bet. One path for the index and the game page both, because the
   * ticket, the fill and the receipt are the same three things in either place
   * — the only difference is how much of the board the price was read off.
   */
  const placeBet = useCallback(
    (req: BetRequest) => {
      const claim = claimFor(req.marketId, req.outcome)
      if (!claim) return
      // Read the book, write the receipt, then set state — rather than doing all
      // three inside a setState updater. React is entitled to run an updater
      // twice, and an updater that also fires a toast and a tape entry fires
      // those twice too.
      const shares = sharesForStake(req.book, req.side, stake)
      const result = trade(portfolio, req.book, {
        gameId: req.gameId,
        gameLabel: req.gameLabel,
        marketId: req.marketId,
        outcomeId: req.outcome.id,
        label: req.outcome.label,
        side: req.side,
        shares,
        ply: req.ply,
        claim,
        depth: req.depth,
      })
      setPortfolio(result.portfolio)
      setToast(
        result.rejected
          ? `Rejected — ${result.rejected}`
          : `${req.side === 'buy' ? 'Bought' : 'Sold'} ${result.filled} × ${req.outcome.label}` +
            ` @ ${result.avgPrice.toFixed(1)}¢ — $${((result.filled * result.avgPrice) / 100).toFixed(2)}`,
      )
      if (!result.rejected && result.filled > 0 && walletRef.current.account) {
        const marketPly = marketPlyFor(claim, req.ply, settlesAtPly(claim, req.ply, req.depth))
        void placeViaWalletOracle({ gameId: req.gameId, marketPly, claim, side: req.side }, STAKE_WEI).catch((err) =>
          console.warn(`[chain] mirror fill: ${String((err as { message?: string } | null)?.message ?? err)}`),
        )
      }
    },
    [portfolio, stake],
  )

  const onLobbyBet = useCallback(
    ({ gameId, gameLabel, outcome, book }: LobbyBet) =>
      placeBet({
        gameId,
        gameLabel,
        marketId: 'winner',
        outcome,
        side: 'buy',
        book,
        ply: 0,
        depth: 1,
      }),
    [placeBet],
  )

  return (
    <div className={`app${target ? ' app--game' : ' app--lobby'}`}>
      <Header
        portfolio={portfolio}
        stake={{ value: stake, onChange: setStake }}
        onHome={() => route.go('/')}
        search={target ? undefined : { value: query, onChange: setQuery }}
        categories={target ? undefined : { items: categories, active: sport, onSelect: setSport }}
        chain={
          <WalletPill
            claimable={claimable}
            onClaimed={(id) => setClaimable((c) => c.filter((m) => m.marketId !== id))}
          />
        }
      >
        {target && (
          <button
            type="button"
            className="ghost"
            onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
            title="Flip the board"
          >
            flip
          </button>
        )}
      </Header>

      {target ? (
        <GameView
          key={`${target.source}-${target.id}`}
          source={target.source}
          id={target.id}
          orientation={orientation}
          portfolio={portfolio}
          setPortfolio={setPortfolio}
          placeBet={placeBet}
          setToast={setToast}
          settled={settled}
          setSettled={setSettled}
          onSettledChain={onSettledChain}
          onHome={() => route.go('/')}
        />
      ) : sport === 'chess' ? (
        <Lobby
          lobby={lobby}
          query={query}
          portfolio={portfolio}
          onOpen={(source, id) => route.go(`/game/${source}/${id}`)}
          onBet={onLobbyBet}
        />
      ) : (
        <main className="lobby">
          <p className="lobby__empty">
            No {categories.find((c) => c.id === sport)?.label} markets yet — chess is the only
            feed wired up.
          </p>
        </main>
      )}

      {toast && (
        <button type="button" className="toast" onClick={() => setToast(null)}>
          {toast}
        </button>
      )}
    </div>
  )
}

/**
 * The heading of one player's column: who they are, their clock, and whether
 * their book is being priced one ply out or two.
 */
function RailHead({
  color,
  game,
  turn,
  markets,
  material,
}: {
  color: 'w' | 'b'
  game: GameState
  turn: 'w' | 'b'
  markets: ColorMarkets
  material: number
}) {
  const player = color === 'w' ? game.meta?.white : game.meta?.black
  const running = turn === color && game.status === 'live'
  const clock = useTickingClock(
    color === 'w' ? game.clock.w : game.clock.b,
    game.clockStampedAt,
    running,
  )
  const advantage = color === 'w' ? material : -material
  const onTurn = color === turn

  return (
    <header className={`rail__head${onTurn ? ' rail__head--on' : ''}`}>
      <span className="rail__who">
        <span className={`rail__dot rail__dot--${color}`} aria-hidden="true" />
        <span className="rail__name">{player?.name ?? (color === 'w' ? 'White' : 'Black')}</span>
        {player?.rating != null && <span className="rail__rating">{player.rating}</span>}
        {advantage > 0 && <span className="rail__material">+{advantage}</span>}
      </span>
      <span className="rail__meta">
        {onTurn ? (
          <span className="rail__turn">to move</span>
        ) : (
          markets.depth === 2 && (
            <span className="rail__depth" title="Priced through the opponent's reply">
              2-ply
            </span>
          )
        )}
        <span className={`rail__clock${clock !== null && clock < 10 ? ' rail__clock--low' : ''}`}>
          {formatClock(clock)}
        </span>
      </span>
    </header>
  )
}

interface GameViewProps {
  source: 'live' | 'demo'
  id: string
  orientation: 'w' | 'b'
  portfolio: Portfolio
  setPortfolio: React.Dispatch<React.SetStateAction<Portfolio>>
  placeBet: (req: BetRequest) => void
  setToast: (t: string | null) => void
  settled: Settled[]
  setSettled: React.Dispatch<React.SetStateAction<Settled[]>>
  /** Mirror a round of settlements onto the chain (resolve wins, cancel voids). */
  onSettledChain: (closed: Settled[]) => void
  onHome: () => void
}

function GameView({
  source,
  id,
  orientation,
  portfolio,
  setPortfolio,
  placeBet,
  setToast,
  settled,
  setSettled,
  onSettledChain,
  onHome,
}: GameViewProps) {
  const [hovered, setHovered] = useState<string[] | null>(null)

  const game = useGameStream(streamPathFor(source, id))
  const turn = useMemo(() => {
    try { return new Chess(game.fen).turn() } catch { return 'w' as const }
  }, [game.fen])

  const pricing = usePricing(game.fen, game.ply)
  const material = materialBalance(game.fen)
  const epoch = `${game.meta?.id ?? id}:${game.ply}`

  // The same key the lobby bets under, so a wager taken on the index and one
  // taken here are the same position on the same game.
  const gameId = `${source}:${id}`
  const gameLabel = game.meta ? `${game.meta.white.name} vs ${game.meta.black.name}` : id

  // Terminal on the board, or the feed stopped: either way nothing more will be
  // priced here. A live game is far more often resigned than mated, and lichess
  // reports that by closing the stream rather than by sending a result — so a
  // page that only noticed checkmate would leave a dead board quoting prices.
  const finished = game.gameOver || game.status === 'ended'

  const winner = useMemo(
    () =>
      winnerMarket(
        {
          whiteRating: game.meta?.white?.rating ?? null,
          blackRating: game.meta?.black?.rating ?? null,
          speed: game.meta?.speed ?? null,
          material,
        },
        { white: game.meta?.white?.name, black: game.meta?.black?.name },
      ),
    [game.meta, material],
  )

  const onTrade = useCallback(
    ({ marketId, outcome, side, book }: { marketId: string; outcome: Outcome; side: 'buy' | 'sell'; book: Book }) => {
      const color = (outcome.meta?.color as 'w' | 'b') ?? 'w'
      const positional = marketId === 'winner' || marketId === 'horizon'
      const depth = positional ? 1 : color === 'w' ? pricing.white.depth : pricing.black.depth
      placeBet({ gameId, gameLabel, marketId, outcome, side, book, ply: game.ply, depth })
    },
    [game.ply, gameId, gameLabel, pricing.white.depth, pricing.black.depth, placeBet],
  )

  // Settle whatever the board can now answer. These markets resolve every
  // move, so a position is either paid out or still open — never marked
  // against a position it was not written on. The result market is the one
  // exception, and it waits for the game to end — at which point anything the
  // game can no longer answer is voided rather than left holding cash.
  //
  // The stamp is what makes this run once per ply. The effect reads the
  // portfolio, so it re-fires on its own settlement and on every bet placed;
  // both of those come back to the same ply and stop here.
  const settledAt = useRef('')
  useEffect(() => {
    const stamp = `${game.ply}:${finished}`
    if (stamp === settledAt.current) return
    settledAt.current = stamp
    const round = settleAll(portfolio, game.moves, { over: game.gameOver, winner: game.winner }, gameId)
    const swept = finished
      ? voidOpen(round.portfolio, gameId)
      : { portfolio: round.portfolio, settled: [] as Settled[] }
    const closed = [...round.settled, ...swept.settled]
    if (closed.length === 0) return
    setPortfolio(swept.portfolio)
    setSettled((s) => [...closed, ...s].slice(0, 40))
    onSettledChain(closed)
    const net = closed.reduce((x, r) => x + r.pnl, 0)
    setToast(`Settled ${closed.length} — ${net >= 0 ? '+' : '−'}${Math.abs(net / 100).toFixed(2)}`)
  }, [
    game.ply,
    game.moves,
    game.gameOver,
    game.winner,
    finished,
    gameId,
    portfolio,
    setPortfolio,
    setSettled,
    onSettledChain,
    setToast,
  ])

  const onMove = turn === 'w' ? pricing.white : pricing.black
  const defaultCandidates = onMove.capture[0]?.squares ?? []

  /** One player's whole book: two binaries, then the piece board. */
  const rail = (color: 'w' | 'b', markets: ColorMarkets) => {
    const who = color === 'w' ? 'White' : 'Black'
    return (
      <aside className={`rail rail--${color}`}>
        <RailHead color={color} game={game} turn={turn} markets={markets} material={material} />

        <Market
          id={`capture-${color}`}
          question={`Does ${who} capture?`}
          outcomes={markets.capture}
          epoch={epoch}
          variant="line"
          onTrade={onTrade}
          onHover={setHovered}
        />

        <Market
          id={`blunder-${color}`}
          question={`Does ${who} blunder?`}
          outcomes={markets.blunder}
          epoch={epoch}
          variant="line"
          onTrade={onTrade}
          onHover={setHovered}
        />

        <Market
          id={`piece-${color}`}
          question={`Which piece does ${who} move?`}
          outcomes={markets.piece}
          epoch={epoch}
          variant="dial"
          columns={2}
          renderGlyph={(o) => (
            <PieceGlyph type={(o.meta?.piece ?? 'p') as PieceSymbol} color={color} />
          )}
          onTrade={onTrade}
          onHover={setHovered}
        />
      </aside>
    )
  }

  const board = (
    <Board
      fen={game.fen}
      orientation={orientation}
      lastMove={game.lastMove}
      checkSquare={game.checkSquare}
      candidates={finished ? [] : (hovered ?? defaultCandidates)}
    />
  )

  // A finished game has no book left to draw, so the rails come off and the
  // board keeps the room: position on the left, the settlement on the right.
  if (finished) {
    // No positions strip under it: this game's book is closed, and the panel
    // beside the board is already the tape.
    return (
      <main className="stage stage--over">
        <section className="stage__centre">{board}</section>
        <Result
          game={game}
          settled={settled.filter((s) => s.position.gameId === gameId)}
          onHome={onHome}
        />
      </main>
    )
  }

  return (
    <>
      <main className="stage">
        {rail('w', pricing.white)}

        <section className="stage__centre">
          {board}

          {/* The two markets that belong to the position rather than to a
              player, side by side so the board keeps its height. */}
          <div className="strip">
            <Market
              id="winner"
              question="Who wins?"
              outcomes={winner}
              epoch={epoch}
              variant="dial"
              columns={3}
              onTrade={onTrade}
            />

            <Market
              id="horizon"
              question="How soon is the next check?"
              outcomes={pricing.horizon}
              epoch={epoch}
              variant="dial"
              columns={4}
              onTrade={onTrade}
            />
          </div>
        </section>

        {rail('b', pricing.black)}
      </main>

      <Positions
        portfolio={portfolio}
        pricing={pricing}
        settled={settled.slice(0, 8)}
        ply={game.ply}
      />
    </>
  )
}
