import { useMemo } from 'react'
import { Chess, type Square } from 'chess.js'
import { Piece } from './Pieces'

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const

export interface BoardProps {
  fen: string
  orientation: 'w' | 'b'
  lastMove: { from: string; to: string } | null
  checkSquare: string | null
  /** Squares the leading market outcome would land on, dimly ringed. */
  candidates?: string[]
}

interface Placed {
  square: string
  type: ReturnType<Chess['get']> extends undefined ? never : NonNullable<ReturnType<Chess['get']>>['type']
  color: 'w' | 'b'
}

export function Board({ fen, orientation, lastMove, checkSquare, candidates = [] }: BoardProps) {
  const placed = useMemo<Placed[]>(() => {
    const chess = new Chess()
    try {
      chess.load(fen)
    } catch {
      return []
    }
    const out: Placed[] = []
    for (const row of chess.board()) {
      for (const sq of row) {
        if (sq) out.push({ square: sq.square, type: sq.type, color: sq.color })
      }
    }
    return out
  }, [fen])

  const files = orientation === 'w' ? FILES : [...FILES].reverse()
  const ranks = orientation === 'w' ? RANKS : [...RANKS].reverse()
  const candidateSet = useMemo(() => new Set(candidates), [candidates])

  const coord = (square: string) => ({
    x: files.indexOf(square[0] as (typeof FILES)[number]),
    y: ranks.indexOf(square[1] as (typeof RANKS)[number]),
  })

  return (
    <div className="board" role="img" aria-label={`Chess position: ${fen}`}>
      <div className="board__squares">
        {ranks.map((rank, y) =>
          files.map((file, x) => {
            const square = `${file}${rank}`
            const dark = (x + y) % 2 === 1
            const classes = ['sq', dark ? 'sq--dark' : 'sq--light']
            if (lastMove && (lastMove.from === square || lastMove.to === square)) classes.push('sq--last')
            if (checkSquare === square) classes.push('sq--check')
            if (candidateSet.has(square)) classes.push('sq--candidate')
            return (
              <div key={square} className={classes.join(' ')}>
                {x === 0 && <span className="sq__rank">{rank}</span>}
                {y === 7 && <span className="sq__file">{file}</span>}
              </div>
            )
          }),
        )}
      </div>

      <div className="board__pieces">
        {placed.map((p) => {
          const { x, y } = coord(p.square)
          // The moved piece slides in from where it came from. Deriving the
          // delta from lastMove means we never have to track piece identity
          // across renders — the animation is a property of the square, not of
          // a React key that would break on every capture.
          const moved = lastMove?.to === p.square
          const from = moved ? coord(lastMove.from) : null
          const style = {
            '--x': x,
            '--y': y,
            ...(from ? { '--dx': from.x - x, '--dy': from.y - y } : {}),
          } as React.CSSProperties
          return (
            <div
              key={p.square}
              className={`board__piece${moved ? ' board__piece--moved' : ''}`}
              style={style}
            >
              <Piece type={p.type} color={p.color} />
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Material balance in pawns, positive when White is ahead. */
export function materialBalance(fen: string): number {
  const values: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }
  let total = 0
  const board = fen.split(' ')[0]
  for (const ch of board) {
    const lower = ch.toLowerCase()
    if (values[lower] === undefined) continue
    total += (ch === lower ? -1 : 1) * values[lower]
  }
  return total
}

export const squareExists = (s: string): s is Square => /^[a-h][1-8]$/.test(s)
