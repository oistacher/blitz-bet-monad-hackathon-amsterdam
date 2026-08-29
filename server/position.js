import { Chess } from 'chess.js'

/**
 * Lichess is inconsistent about how much FEN it gives you: the TV feed sends a
 * placement-only field, `/api/stream/game` sends a full one, and neither is
 * guaranteed across endpoints. Rather than trust the wire, we keep our own
 * board and drive it with the `lm` (last move, UCI) field, falling back to
 * loading the FEN — padded to six fields — only when a move fails to apply.
 */
export class PositionTracker {
  constructor(fen) {
    this.chess = new Chess()
    if (fen && fen !== 'startpos') this.loadLoose(fen, 'w')
  }

  /** Pad a placement-only FEN out to six fields so chess.js will take it. */
  static pad(fen, turn) {
    const parts = String(fen).trim().split(/\s+/)
    if (parts.length >= 6) return parts.slice(0, 6).join(' ')
    const placement = parts[0]
    const side = parts[1] && /^[wb]$/.test(parts[1]) ? parts[1] : turn
    // Castling rights are unknowable from placement alone. Claim the maximal
    // set that the piece layout can support; chess.js rejects impossible ones.
    const rank1 = placement.split('/')[7] || ''
    const rank8 = placement.split('/')[0] || ''
    let castling = ''
    if (rank1.includes('K')) {
      if (rank1.endsWith('R') || /R[^/]*K/.test(rank1) === false) castling += 'K'
      castling += 'Q'
    }
    if (rank8.includes('k')) castling += 'kq'
    return `${placement} ${side} ${castling || '-'} - 0 1`
  }

  loadLoose(fen, turn) {
    const candidates = [fen]
    const parts = String(fen).trim().split(/\s+/)
    if (parts.length < 6) {
      candidates.length = 0
      for (const side of turn === 'b' ? ['b', 'w'] : ['w', 'b']) {
        candidates.push(PositionTracker.pad(fen, side))
        candidates.push(`${parts[0]} ${side} - - 0 1`)
      }
    }
    for (const c of candidates) {
      try {
        this.chess.load(c, { skipValidation: false })
        return true
      } catch { /* try the next shape */ }
    }
    try {
      this.chess.load(candidates[0], { skipValidation: true })
      return true
    } catch {
      return false
    }
  }

  /** Apply one wire update. Returns true if the board actually moved on. */
  update({ fen, lm }) {
    if (lm) {
      const from = lm.slice(0, 2)
      const to = lm.slice(2, 4)
      const promotion = lm.length > 4 ? lm[4] : undefined
      try {
        const played = this.chess.move({ from, to, promotion })
        if (played) return true
      } catch { /* fall through to a FEN reload */ }
    }
    if (fen) {
      const before = this.chess.fen()
      const ok = this.loadLoose(fen, this.chess.turn())
      return ok && this.chess.fen() !== before
    }
    return false
  }

  fen() { return this.chess.fen() }
  turn() { return this.chess.turn() }
  isGameOver() { return this.chess.isGameOver() }
}
