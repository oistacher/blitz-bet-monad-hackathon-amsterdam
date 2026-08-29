import type { PieceSymbol } from 'chess.js'

/**
 * A purpose-drawn piece set.
 *
 * Google Fonts and every CDN are blocked, and Unicode chess glyphs are not an
 * option either: the black glyphs render solid and the white ones outlined,
 * with coverage that varies by installed font, so "which side is this" becomes
 * a function of the user's machine. These are plain geometry in a 45×45 box,
 * filled with `currentColor` and stroked with the board's own line colour, so
 * white and black are the *same* silhouette in two colours — unambiguous
 * everywhere, and deliberately flat to sit beside a financial UI.
 *
 * Every piece shares one base, so the set reads as a set. The shapes are pushed
 * apart on the axis that matters at 60px: the king is wide and squat, the
 * bishop tall and narrow, so the two never blur into each other the way a
 * ball-and-cross bishop does.
 */

const BASE = 'M11 30.4h23c1 2.2 2.6 3.6 4.4 4.3H6.6c1.8-.7 3.4-2.1 4.4-4.3z M8 34.8h29v2.2H8z'

interface Glyph {
  /** Filled silhouette. */
  body: string
  /** Stroke-only detail drawn on top — a slit, an eye, a waist line. */
  detail?: string
}

const P: Record<PieceSymbol, Glyph> = {
  p: {
    body: `M22.5 9.1a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z
           M19.2 17.4h6.6c.4 3.8 2.3 9.2 4.7 13H14.5c2.4-3.8 4.3-9.2 4.7-13z ${BASE}`,
  },
  r: {
    body: `M11 10.4h4.6v3.3h4.6v-3.3h4.6v3.3h4.6v-3.3H34v7.6l-3.2 2.7 1 9.7H13.2l1-9.7L11 18z ${BASE}`,
    detail: 'M14.2 20.7h16.6',
  },
  n: {
    body: `M14.4 30.4c0-6 2-9.6 5-12.1 2-1.7 3.5-3 4-5.2-1.6.6-3 1.8-4 3.4-1 1.5-2.6 2-4 1.2
           -1.6-.9-1.8-2.6-.8-4.2l3.6-5.6c1.4-2.2 3.6-3.6 6.4-3.6 5.6 0 10.3 4.4 10.8 10.6
           l.9 12c0 1.3.2 2.4.5 3.5H14.4z ${BASE}`,
    detail: 'M17.5 14.3v.01',
  },
  b: {
    // Tall and narrow: a pointed mitre with a diagonal slit, over a slim collar.
    body: `M22.5 6.6a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6z
           M22.5 10.4c4.3 3.9 6.6 8.8 6.6 13 0 3.4-2.2 5.8-6.6 7-4.4-1.2-6.6-3.6-6.6-7
           0-4.2 2.3-9.1 6.6-13z ${BASE}`,
    detail: 'M19.8 17.3l5.4 5.4',
  },
  q: {
    body: `M8 13.3a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4z
           M15.2 10.1a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4z
           M22.5 8.6a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4z
           M29.8 10.1a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4z
           M37 13.3a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4z
           M9.4 18.8l2.9-2.3 2.7 8.1 5.1-8.8 2.4 8.9 2.4-8.9 5.1 8.8 2.7-8.1 2.9 2.3-2.5 11.6H11.9z ${BASE}`,
    detail: 'M12.6 26.6h19.8',
  },
  k: {
    // Wide and squat: the deliberate opposite of the bishop.
    body: `M21.4 6.4h2.2v9.2h-2.2z M18.5 9.4h8v2.2h-8z
           M22.5 14.8c6.1 0 10.4 3.5 10.4 7.8 0 3.2-2.7 5.9-4.5 7.8H16.6c-1.8-1.9-4.5-4.6-4.5-7.8
           0-4.3 4.3-7.8 10.4-7.8z ${BASE}`,
    detail: 'M16.9 24.6c3.7-2.1 7.5-2.1 11.2 0',
  },
}

export interface PieceProps {
  type: PieceSymbol
  color: 'w' | 'b'
  className?: string
}

export function Piece({ type, color, className }: PieceProps) {
  const glyph = P[type]
  return (
    <svg
      viewBox="0 0 45 45"
      className={`piece piece--${color} ${className ?? ''}`}
      aria-hidden="true"
      focusable="false"
    >
      <path d={glyph.body} />
      {glyph.detail && <path className="piece__detail" d={glyph.detail} />}
    </svg>
  )
}

/** The same glyph at label size, for market rows and the move list. */
export function PieceGlyph({ type, color = 'w' }: { type: PieceSymbol; color?: 'w' | 'b' }) {
  return <Piece type={type} color={color} className="piece--glyph" />
}
