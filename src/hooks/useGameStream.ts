import { useEffect, useRef, useState } from 'react'
import { Chess } from 'chess.js'
import { isBlunder } from '../lib/markets'
import type { PlayedMove } from '../lib/settlement'

export interface PlayerInfo {
  name: string
  title: string | null
  rating: number | null
}

export interface GameMeta {
  id: string
  source: 'live' | 'demo'
  name: string
  event: string
  speed: string
  white: PlayerInfo
  black: PlayerInfo
  totalPlies?: number
}

export type StreamStatus = 'idle' | 'connecting' | 'live' | 'ended' | 'error'

export interface GameState {
  meta: GameMeta | null
  fen: string
  lastMove: { from: string; to: string } | null
  ply: number
  /** Server-reported clocks in seconds. Null when the source has none. */
  clock: { w: number | null; b: number | null }
  /** Wall time the clocks were last stamped, for local ticking. */
  clockStampedAt: number
  history: string[]
  /** Every move seen since we connected, in the shape settlement needs. */
  moves: PlayedMove[]
  status: StreamStatus
  error: string | null
  inCheck: boolean
  checkSquare: string | null
  gameOver: boolean
  /** How it finished, in words. */
  result: string | null
  /** How it finished, in a form settlement can act on. */
  winner: 'w' | 'b' | 'draw' | null
}

const EMPTY: GameState = {
  meta: null,
  fen: new Chess().fen(),
  lastMove: null,
  ply: 0,
  clock: { w: null, b: null },
  clockStampedAt: 0,
  history: [],
  moves: [],
  status: 'idle',
  error: null,
  inCheck: false,
  checkSquare: null,
  gameOver: false,
  result: null,
  winner: null,
}

function kingSquare(chess: Chess, color: 'w' | 'b'): string | null {
  for (const row of chess.board()) {
    for (const sq of row) {
      if (sq && sq.type === 'k' && sq.color === color) return sq.square
    }
  }
  return null
}

/**
 * The ending, said twice: once for a reader and once for settlement.
 *
 * The two have to come off the same board in the same breath. Deriving the
 * winner from the sentence afterwards is how the result market came to never
 * pay out at all — the parser was looking for a `1-0` scoreline that this
 * stream has never once sent.
 */
function describe(chess: Chess): { text: string; winner: 'w' | 'b' | 'draw' } | null {
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'b' : 'w'
    return { text: `${winner === 'w' ? 'White' : 'Black'} wins by checkmate`, winner }
  }
  if (chess.isStalemate()) return { text: 'Draw — stalemate', winner: 'draw' }
  if (chess.isInsufficientMaterial()) return { text: 'Draw — insufficient material', winner: 'draw' }
  if (chess.isThreefoldRepetition()) return { text: 'Draw — threefold repetition', winner: 'draw' }
  if (chess.isDrawByFiftyMoves()) return { text: 'Draw — fifty-move rule', winner: 'draw' }
  if (chess.isDraw()) return { text: 'Draw', winner: 'draw' }
  return null
}

/**
 * Subscribe to one game over SSE. The server emits the same envelope for a live
 * Lichess stream and for a bundled replay, so nothing below knows the
 * difference — only `meta.source` says which it is.
 *
 * SAN history is rebuilt locally rather than trusted from the wire: the live
 * feed gives us positions, not move lists, and joining a game in progress means
 * we only ever see the moves played since we connected.
 */
export function useGameStream(path: string | null): GameState {
  const [state, setState] = useState<GameState>(EMPTY)
  const boardRef = useRef(new Chess())

  useEffect(() => {
    if (!path) {
      setState(EMPTY)
      return
    }
    setState({ ...EMPTY, status: 'connecting' })
    const board = new Chess()
    boardRef.current = board
    const source = new EventSource(path)

    const applyPosition = (data: {
      fen: string
      lm?: string | null
      wc?: number | null
      bc?: number | null
      ply?: number
    }) => {
      let played: ReturnType<Chess['move']> | null = null
      if (data.lm) {
        try {
          played = board.move({
            from: data.lm.slice(0, 2),
            to: data.lm.slice(2, 4),
            promotion: data.lm.length > 4 ? data.lm[4] : undefined,
          })
        } catch {
          board.load(data.fen) // we joined mid-game, or missed a frame
        }
      }
      // Stamp the blunder verdict here, because this is the only place that
      // still has the position the move was played from. Settlement is handed
      // a move list with no board, so without this the market could only ever
      // settle "no blunder" — a bet on Yes would never pay, which is worse
      // than not quoting it. Step back one ply, judge, step forward again:
      // one probe per move, against the same definition the market quotes.
      let blunder: boolean | undefined
      if (played) {
        try {
          board.undo()
          blunder = isBlunder(board, played)
        } catch {
          blunder = undefined
        } finally {
          try {
            board.move({ from: played.from, to: played.to, promotion: played.promotion })
          } catch {
            board.load(data.fen)
          }
        }
      }

      const san = played?.san ?? null
      if (board.fen() !== data.fen) board.load(data.fen)

      const over = board.isGameOver()
      const ending = over ? describe(board) : null
      setState((prev) => {
        const ply = data.ply ?? prev.ply + 1
        const move: PlayedMove | null = played
          ? {
              ply,
              san: played.san,
              piece: played.piece,
              color: played.color,
              captured: Boolean(played.captured),
              check: played.san.endsWith('+') || played.san.endsWith('#'),
              blunder,
            }
          : null
        return {
        ...prev,
        fen: board.fen(),
        lastMove: data.lm ? { from: data.lm.slice(0, 2), to: data.lm.slice(2, 4) } : null,
        ply,
        clock: { w: data.wc ?? prev.clock.w, b: data.bc ?? prev.clock.b },
        clockStampedAt: performance.now(),
        history: san ? [...prev.history, san] : prev.history,
        moves: move ? [...prev.moves, move] : prev.moves,
        inCheck: board.inCheck(),
        checkSquare: board.inCheck() ? kingSquare(board, board.turn()) : null,
        gameOver: over,
        result: ending ? ending.text : prev.result,
        winner: ending ? ending.winner : prev.winner,
        status: over ? 'ended' : 'live',
        }
      })
    }

    source.addEventListener('game', (e) => {
      const data = JSON.parse((e as MessageEvent).data)
      board.load(data.fen)
      setState({
        ...EMPTY,
        meta: {
          id: data.id,
          source: data.source,
          name: data.name,
          event: data.event,
          speed: data.speed,
          white: data.white,
          black: data.black,
          totalPlies: data.totalPlies,
        },
        fen: board.fen(),
        ply: data.ply ?? 0,
        clock: { w: data.wc ?? null, b: data.bc ?? null },
        clockStampedAt: performance.now(),
        inCheck: board.inCheck(),
        checkSquare: board.inCheck() ? kingSquare(board, board.turn()) : null,
        status: 'live',
      })
    })

    source.addEventListener('position', (e) => applyPosition(JSON.parse((e as MessageEvent).data)))

    source.addEventListener('end', () => {
      setState((prev) => ({ ...prev, status: 'ended' }))
      source.close()
    })

    source.addEventListener('error', (e) => {
      const message = (e as MessageEvent).data
        ? JSON.parse((e as MessageEvent).data).message
        : 'connection lost'
      setState((prev) => ({
        ...prev,
        // A stream that already delivered a game and then closed has simply
        // ended; only a stream that never started is an error worth showing.
        status: prev.meta ? 'ended' : 'error',
        error: prev.meta ? prev.error : message,
      }))
      source.close()
    })

    return () => source.close()
  }, [path])

  return state
}
