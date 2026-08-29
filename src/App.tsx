import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Chess, type PieceSymbol } from 'chess.js'
import { Board, materialBalance } from './components/Board'
import { Market } from './components/Market'
import { PieceGlyph } from './components/Pieces'
import { GamePanel } from './components/GamePanel'
import { GamePicker } from './components/GamePicker'
import { Positions } from './components/Positions'
import { OnchainBar, type ClaimableMarket } from './components/OnchainBar'
import { useGameStream } from './hooks/useGameStream'
import { useLobby } from './hooks/useLobby'
import { usePricing } from './hooks/usePricing'

import { HORIZON_BUCKETS, HORIZON_PLIES, horizonStdError } from './lib/markets'
import type { ChainTradeRequest } from './lib/chain'
import {
  OUTCOME_NO,
  OUTCOME_YES,
  STAKE_WEI,
  deriveMarketId,
  enqueueCancel,
  enqueueResolve,
  placeViaWalletOracle,
  useWallet,
} from './lib/wallet'
import { emptyPortfolio, exposure, trade, type Portfolio } from './lib/portfolio'
import { settlesAtPly } from './lib/settlement'
import { settleAll, type Claim, type Settled } from './lib/settlement'
import type { Book } from './lib/book'
import type { Outcome } from './lib/markets'

const DEFAULT_TICKET = 100 // shares

/** What a click on this outcome is actually a bet on. */
function claimFor(marketId: string, outcome: Outcome, pieceSide: 'w' | 'b'): Claim | null {
  if (marketId === 'capture') return { kind: 'capture', want: outcome.id === 'capture-yes' }
  if (marketId === 'piece') {
    return { kind: 'piece', want: String(outcome.meta?.piece ?? 'p'), color: pieceSide }
  }
  const bucket = HORIZON_BUCKETS.find((b) => b.id === outcome.id)
  return bucket ? { kind: 'horizon', from: bucket.from, to: bucket.to } : null
}

/**
 * Wallet mirror of one fill: the browser is the oracle, so it creates the
 * market itself (no /prepare round-trip) and then signs placeBet with its own
 * stake. Errors are logged, never surfaced into the trade path.
 */
async function walletExportTrade(req: ChainTradeRequest, outcome: number): Promise<void> {
  try {
    const hash = await placeViaWalletOracle(req, outcome, STAKE_WEI)
    if (hash) console.info(`[wallet] staked ${outcome === OUTCOME_YES ? 'YES' : 'NO'} · tx ${hash}`)
  } catch (err) {
    console.warn('wallet stake failed', err)
  }
}

export function App() {
  const lobby = useLobby()
  const [path, setPath] = useState<string | null>(null)
  const [orientation, setOrientation] = useState<'w' | 'b'>('w')
  const [pieceFor, setPieceFor] = useState<'w' | 'b' | null>(null)
  const [portfolio, setPortfolio] = useState<Portfolio>(emptyPortfolio)
  const [hovered, setHovered] = useState<string[] | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [settled, setSettled] = useState<Settled[]>([])

  // Default to the first thing the lobby offers: a live game if lichess is
  // reachable, otherwise a bundled one.
  const resolvedPath = useMemo(() => {
    if (path) return path
    if (lobby.loading) return null
    if (lobby.live.length > 0) return `/api/stream/game/${lobby.live[0].id}`
    if (lobby.demo.length > 0) return `/api/stream/demo/${lobby.demo[0].id}`
    return null
  }, [path, lobby])

  const game = useGameStream(resolvedPath)
  const turn = useMemo(() => {
    try { return new Chess(game.fen).turn() } catch { return 'w' as const }
  }, [game.fen])

  // The piece market follows whoever is to move until you pin a side yourself.
  const pieceSide = pieceFor ?? turn
  const pricing = usePricing(game.fen, game.ply, pieceSide)

  const epoch = `${game.meta?.id ?? 'none'}:${game.ply}`

  // Mirror of the live portfolio for side effects (chain export, settle) —
  // these must run outside any setState updater, which StrictMode invokes twice.
  const portfolioRef = useRef(portfolio)
  useEffect(() => { portfolioRef.current = portfolio }, [portfolio])

  // Settled positions whose vault market still owes the wallet a payout.
  const [claimable, setClaimable] = useState<ClaimableMarket[]>([])

  // Wallet mode is the only chain mode: a connected MetaMask is the oracle, so
  // every paper fill mirrors to the vault only when a wallet is joined.
  const wallet = useWallet()

  const onTrade = useCallback(
    ({ marketId, outcome, side, book }: { marketId: string; outcome: Outcome; side: 'buy' | 'sell'; book: Book }) => {
      const claim = claimFor(marketId, outcome, pieceSide)
      if (!claim) return
      const depth = marketId === 'piece' ? pricing.pieceDepth : 1
      const result = trade(portfolioRef.current, book, {
        marketId,
        outcomeId: outcome.id,
        label: outcome.label,
        side,
        shares: DEFAULT_TICKET,
        ply: game.ply,
        claim,
        depth,
      })
      // The paper book never waits on the chain; the mirror is a passenger.
      // A 'sell' is a bet on the complement, so it lands in the NO pool.
      if (result.filled > 0) {
        const req: ChainTradeRequest = {
          gameId: game.meta?.id ?? 'unknown',
          claim,
          side,
          shares: result.filled,
          openedAtPly: game.ply,
          settlesAtPly: settlesAtPly(claim, game.ply, depth),
          avgPrice: result.avgPrice,
        }
        if (wallet.account) {
          void walletExportTrade(req, side === 'buy' ? OUTCOME_YES : OUTCOME_NO)
        }
        // No wallet: paper only — the server is feed-only now, no custodial mirror.
      }
      setToast(
        result.rejected
          ? `Rejected — ${result.rejected}`
          : `${side === 'buy' ? 'Bought' : 'Sold'} ${result.filled} × ${outcome.label} @ ${result.avgPrice.toFixed(1)}¢`,
      )
      portfolioRef.current = result.portfolio
      setPortfolio(result.portfolio)
    },
    [game.ply, pieceSide, pricing.pieceDepth, wallet.account],
  )

  // Settle whatever the board can now answer. These markets resolve every
  // move, so a position is either paid out or still open — never marked
  // against a position it was not written on.
  const settledPly = useRef(-1)
  useEffect(() => {
    if (game.ply === settledPly.current) return
    settledPly.current = game.ply
    const round = settleAll(portfolioRef.current, game.moves)
    if (round.settled.length === 0) return
    setSettled((s) => [...round.settled, ...s].slice(0, 8))
    const net = round.settled.reduce((x, r) => x + r.pnl, 0)
    setToast(
      `Settled ${round.settled.length} — ${net >= 0 ? '+' : '−'}${Math.abs(net / 100).toFixed(2)}`,
    )
    // Mirror the settlement to the vault: the browser is the oracle, so it signs
    // resolveMarket for each market the board just answered. The resolve waits
    // for the betting window to close on its own clock; the paper book is done.
    if (wallet.account) {
      const gameId = game.meta?.id ?? 'unknown'
      const newly: ClaimableMarket[] = []
      for (const s of round.settled) {
        const marketId = deriveMarketId(gameId, s.position.openedAtPly, s.position.claim)
        const outcomeWon = s.position.side === 'buy' ? s.won : !s.won
        enqueueResolve(marketId, outcomeWon)
        newly.push({ marketId, won: s.won })
      }
      setClaimable((c) => [...c, ...newly])
    }
    portfolioRef.current = round.portfolio
    setPortfolio(round.portfolio)
  }, [game.ply, game.moves, wallet.account])

  // A game that ends before a market's settle ply never answers it: refund the
  // pool via cancelMarket (the oracle's only way to close a windowed market).
  const endedHandled = useRef<string | null>(null)
  useEffect(() => {
    if (!wallet.account) return
    if (game.status !== 'ended' && game.status !== 'error') return
    const key = `${game.meta?.id ?? 'none'}:${game.status}`
    if (endedHandled.current === key) return
    endedHandled.current = key
    const gameId = game.meta?.id ?? 'unknown'
    for (const p of portfolioRef.current.positions) {
      enqueueCancel(deriveMarketId(gameId, p.openedAtPly, p.claim))
    }
  }, [game.status, game.meta?.id, wallet.account])

  const captureLeader = pricing.capture[0]
  const horizonError = pricing.horizon.length
    ? horizonStdError(Math.max(...pricing.horizon.map((o) => o.fair)), pricing.playouts)
    : 0

  const badge = game.meta?.source === 'demo' ? 'replay' : game.status

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand" aria-label="BlitzBet">
          <span className="brand__name" aria-hidden="true">Blitz</span>
          <svg className="brand__bolt" viewBox="0 0 24 44" aria-hidden="true">
            <path d="M15.2 0 3 24.2h7.4L8.8 44 21 19.8h-7.4z" />
          </svg>
          <span className="brand__name" aria-hidden="true">Bet</span>
          <span className="brand__tag">live chess prediction market</span>
        </div>

        <GamePicker
          lobby={lobby}
          value={resolvedPath}
          onChange={(next) => { setPath(next); setPieceFor(null) }}
        />

        <div className="topbar__state">
          <span className={`badge badge--${badge}`}>{badge}</span>
          <span className="wallet">
            <span className="wallet__label">balance</span>
            <span className="wallet__value">${(portfolio.cash / 100).toFixed(2)}</span>
          </span>
          <span className="wallet">
            <span className="wallet__label">at risk</span>
            <span className="wallet__value">${(exposure(portfolio) / 100).toFixed(2)}</span>
          </span>
        </div>
      </header>

      {lobby.liveError && (
        <div className="notice" role="status">
          <strong>Live feed unavailable.</strong> {lobby.liveError} — trading bundled replays instead.
        </div>
      )}

      <OnchainBar
        openCount={portfolio.positions.length}
        claimable={claimable}
        onClaimed={(marketId) => setClaimable((c) => c.filter((m) => m.marketId !== marketId))}
      />

      <main className="stage">
        <section className="stage__game">
          <GamePanel
            game={game}
            orientation={orientation}
            turn={turn}
            material={materialBalance(game.fen)}
            onFlip={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
          />
          <Board
            fen={game.fen}
            orientation={orientation}
            lastMove={game.lastMove}
            checkSquare={game.checkSquare}
            candidates={hovered ?? captureLeader?.squares ?? []}
          />
        </section>

        <aside className="stage__rail">
          <Market
            id="capture"
            title="Capture"
            question="Is the next move a capture?"
            outcomes={pricing.capture}
            epoch={epoch}
            ply={game.ply}
            onTrade={onTrade}
            onHover={setHovered}
            note={
              pricing.legalMoves > 0
                ? `${pricing.legalMoves} legal moves · ${turn === 'w' ? 'White' : 'Black'} to move`
                : undefined
            }
          />

          <Market
            id="piece"
            title="Piece"
            question={
              pieceSide === turn
                ? 'Which piece moves next?'
                : 'Which piece do they answer with?'
            }
            outcomes={pricing.piece}
            epoch={epoch}
            ply={game.ply}
            onTrade={onTrade}
            onHover={setHovered}
            renderLabel={(o) => (
              <>
                <PieceGlyph type={(o.meta?.piece ?? 'p') as PieceSymbol} color={pieceSide} />
                <span>{o.label}</span>
              </>
            )}
            toolbar={
              <div className="segmented" role="group" aria-label="Bet on which player">
                {(['w', 'b'] as const).map((side) => {
                  const player = side === 'w' ? game.meta?.white : game.meta?.black
                  return (
                    <button
                      key={side}
                      type="button"
                      className={`segmented__btn${pieceSide === side ? ' segmented__btn--on' : ''}`}
                      onClick={() => setPieceFor(side)}
                      aria-pressed={pieceSide === side}
                    >
                      <span className={`segmented__dot segmented__dot--${side}`} aria-hidden="true" />
                      <span className="segmented__name">{player?.name ?? (side === 'w' ? 'White' : 'Black')}</span>
                      {side === turn && <span className="segmented__turn">to move</span>}
                    </button>
                  )
                })}
              </div>
            }
            note={
              pricing.piece.length === 0 ? undefined : pieceSide === turn ? (
                'Priced on the move about to be played.'
              ) : (
                <>
                  Priced <strong>two plies out</strong> — {(pricing.pieceCoverage * 100).toFixed(0)}% of
                  the opponent's replies expanded. Wider than a live market by construction.
                </>
              )
            }
          />

          <Market
            id="horizon"
            title="Next check"
            question={`How soon is the next check or mate? (within ${HORIZON_PLIES} plies)`}
            outcomes={pricing.horizon}
            epoch={epoch}
            ply={game.ply}
            provisional={!pricing.converged}
            onTrade={onTrade}
            note={
              <>
                {pricing.playouts} Monte-Carlo playouts · ±{(horizonError * 100).toFixed(1)}pp
                {pricing.converged ? '' : ' · converging'}
                {pricing.mateShare > 0.02 && (
                  <> · <strong>{(pricing.mateShare * 100).toFixed(0)}% end in mate</strong></>
                )}
              </>
            }
          />

          <Positions portfolio={portfolio} pricing={pricing} settled={settled} ply={game.ply} />
        </aside>
      </main>

      {toast && (
        <button type="button" className="toast" onClick={() => setToast(null)}>
          {toast}
        </button>
      )}
    </div>
  )
}
