import type { PieceSymbol } from 'chess.js'

/**
 * Cburnett — the piece set Lichess and Wikipedia both ship, drawn by Colin
 * M.L. Burnett and licensed CC BY-SA 3.0. It replaces a hand-rolled set of
 * CSS-adjacent paths that never looked like chess: the shapes here are the
 * ones every player already reads without thinking, and white-versus-black is
 * carried by fill against outline the way a real board does it, so the two
 * sides stay unambiguous at 20px as well as at 60px.
 */

const LETTER: Record<PieceSymbol, string> = {
  p: 'P', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K',
}

const NAME: Record<PieceSymbol, string> = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
}

const src = (type: PieceSymbol, color: 'w' | 'b') => `/pieces/${color}${LETTER[type]}.svg`

export interface PieceProps {
  type: PieceSymbol
  color: 'w' | 'b'
  className?: string
}

export function Piece({ type, color, className }: PieceProps) {
  return (
    <img
      className={`piece piece--${color} ${className ?? ''}`}
      src={src(type, color)}
      alt=""
      draggable={false}
      aria-hidden="true"
    />
  )
}

/** The same piece at label size, for market cells and the move list. */
export function PieceGlyph({ type, color = 'w' }: { type: PieceSymbol; color?: 'w' | 'b' }) {
  return (
    <img
      className="piece piece--glyph"
      src={src(type, color)}
      alt={NAME[type]}
      draggable={false}
    />
  )
}
