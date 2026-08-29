import { Chess, type Move, type PieceSymbol, type Square } from 'chess.js'

/**
 * A move policy — a probability distribution over the legal moves in a
 * position. There is no engine behind this: Stockfish's WASM build is far too
 * heavy to ship for a market that reprices every few seconds, and we do not
 * want the *best* move anyway. We want the move a human at this level actually
 * plays, because that is what the market has to settle against.
 *
 * Everything is scored in pawns, then squashed with a softmax.
 *
 * Two accuracy modes exist because the two callers have opposite needs. Pricing
 * the visible position happens once per ply and should be as good as we can
 * make it; the Monte-Carlo rollout evaluates ~10,000 positions per repricing
 * and has to be an order of magnitude cheaper. `exact` mode plays the move to
 * test the destination square; `fast` mode judges it from the pre-move board.
 */

export const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3.2, b: 3.3, r: 5, q: 9, k: 0 }

export const PIECE_ORDER: PieceSymbol[] = ['p', 'n', 'b', 'r', 'q', 'k']

export const PIECE_NAME: Record<PieceSymbol, string> = {
  p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King',
}

/** Softmax temperature. Lower = more decisive, higher = more diffuse. */
export const TEMPERATURE = 0.62

const FILES = 'abcdefgh'
const CENTRAL_FILES = new Set(['d', 'e'])

function fileIndex(sq: string) { return FILES.indexOf(sq[0]) }
function rankIndex(sq: string) { return Number(sq[1]) - 1 }

/** Distance from the middle of the board, 0 (corner) .. 1 (centre). */
function centrality(sq: string) {
  const f = Math.abs(fileIndex(sq) - 3.5) / 3.5
  const r = Math.abs(rankIndex(sq) - 3.5) / 3.5
  return 1 - (f + r) / 2
}

export interface ScoredMove {
  move: Move
  score: number
  prob: number
  /**
   * The safety probe's two readings, carried out of the policy because scoring
   * has already paid for them. The blunder market is a threshold on `shed` and
   * a reweighting by `penalty`; recomputing either would mean playing and
   * unplaying every legal move a second time.
   */
  shed: number
  penalty: number
}

export interface PolicyContext {
  /** Destination square of the opponent's last move, if it was a capture. */
  recaptureSquare?: string | null
  ply: number
  /** Skip the play-it-and-look safety probe. ~12x faster, slightly blunter. */
  fast?: boolean
}

/** Two readings of the same safety probe. See `exposure`. */
export interface Exposure {
  /** What the policy subtracts from the move's score, in pawns. */
  penalty: number
  /** The same probe read as plain material, in pawns. */
  shed: number
}

const SAFE: Exposure = { penalty: 0, shed: 0 }

/**
 * How much material the moved piece is likely to shed by landing on `to`.
 *
 * The two numbers are deliberately not the same figure. `penalty` carries the
 * policy's own weights — a piece left hanging deters a human more than its
 * face value, a losing trade rather less — and those weights were tuned to
 * shape the softmax, not to answer "how much did this move drop". `shed` is
 * the raw material, which is what a market quoting blunders has to threshold
 * against; scaling it would make the threshold meaningless.
 *
 * `shed` is *gross*: it ignores whatever the move captured on the way in. A
 * caller that cares about sacrifices has to net the capture off itself. The
 * penalty is left exactly as it was — the exact path has never netted the
 * capture, and changing it now would move every price in the capture and piece
 * books for a reason that has nothing to do with them.
 */
export function exposure(chess: Chess, move: Move, them: 'w' | 'b', me: 'w' | 'b', fast: boolean): Exposure {
  if (move.piece === 'k') return SAFE // the king can never legally move to an attacked square

  if (fast) {
    // Judged from the position *before* the move. Blind to discovered attacks
    // and to defenders that only appear once the piece has left, but this runs
    // inside the rollout's inner loop where correctness is bought with speed.
    if (!chess.isAttacked(move.to as Square, them)) return SAFE
    // `attackers` counts the mover itself, which is about to vacate `from`.
    const defenders = chess.attackers(move.to as Square, me).filter((sq) => sq !== move.from).length
    const value = VALUE[move.piece] - (move.captured ? VALUE[move.captured] : 0)
    return defenders === 0
      ? { penalty: 1.15 * Math.max(0, value), shed: VALUE[move.piece] }
      // Nothing here knows what would recapture, so a pawn is assumed — the
      // cheapest thing that could, and therefore the most it can cost.
      : { penalty: 0.42 * Math.max(0, value - 1), shed: Math.max(0, VALUE[move.piece] - 1) }
  }

  chess.move({ from: move.from, to: move.to, promotion: move.promotion })
  try {
    if (!chess.isAttacked(move.to as Square, them)) return SAFE
    const defenders = chess.attackers(move.to as Square, me)
    if (defenders.length === 0) return { penalty: 1.15 * VALUE[move.piece], shed: VALUE[move.piece] }
    let cheapest = 99
    for (const sq of chess.attackers(move.to as Square, them)) {
      const p = chess.get(sq as Square)
      if (p) cheapest = Math.min(cheapest, VALUE[p.type])
    }
    // Losing a trade still costs, just less than dropping a piece outright —
    // the piece goes, the cheapest attacker comes back.
    const traded = Math.max(0, VALUE[move.piece] - cheapest)
    return { penalty: 0.42 * traded, shed: traded }
  } finally {
    chess.undo()
  }
}

/**
 * Score a single move. Each term is one line of chess intuition; the weights
 * are tuned so that in a quiet middlegame the top move takes ~20-35% of the
 * mass, which is roughly how predictable club-to-master play actually is.
 *
 * Returns the safety probe's material reading alongside the score. It is the
 * one term here that costs a board mutation, so anything downstream that wants
 * it gets it from this call rather than paying for the probe twice.
 */
export function scoreMove(chess: Chess, move: Move, ctx: PolicyContext): { score: number; risk: Exposure } {
  const me = move.color
  const them = me === 'w' ? 'b' : 'w'
  let s = 0

  // MVV-LVA: winning material dominates everything else a human considers.
  if (move.captured) {
    s += 1.55 * VALUE[move.captured] - 0.22 * VALUE[move.piece]
  }

  // Promotion. A new queen is decisive; underpromotion almost never happens.
  if (move.promotion) {
    s += move.promotion === 'q' ? 3.6 : 0.4
  }

  // Checks and mates. Mate ends the game, so it swamps the distribution.
  if (move.san.endsWith('#')) s += 12
  else if (move.san.endsWith('+')) s += 0.95

  // Castling — near-automatic in the opening, rarer once the game is settled.
  if (move.isKingsideCastle() || move.isQueensideCastle()) {
    s += ctx.ply < 24 ? 1.2 : 0.3
  }

  const risk = exposure(chess, move, them, me, ctx.fast === true)
  s -= risk.penalty

  // Activity: pieces drift toward the middle, pawns drift forward.
  if (move.piece === 'p') {
    const dir = me === 'w' ? 1 : -1
    s += 0.18 * dir * (rankIndex(move.to) - rankIndex(move.from))
    // Grabbing the centre with a pawn is the single most played opening idea.
    if (ctx.ply < 16 && CENTRAL_FILES.has(move.to[0])) s += 0.55
    if (move.isBigPawn()) s += 0.3
  } else if (move.piece !== 'k') {
    s += 0.7 * (centrality(move.to) - centrality(move.from))
  } else {
    // The king is a liability in the middlegame and an asset in the endgame.
    s += ctx.ply < 40 ? -0.55 : 0.2
  }

  // Recapture. When something was just taken, taking it back is the move.
  if (ctx.recaptureSquare && move.to === ctx.recaptureSquare && move.captured) {
    s += 1.35
  }

  // Opening development: minor pieces out, rooks and the queen stay home.
  if (ctx.ply < 20) {
    const homeRank = me === 'w' ? 0 : 7
    if ((move.piece === 'n' || move.piece === 'b') && rankIndex(move.from) === homeRank) s += 0.7
    if (move.piece === 'q') s -= 0.7
    if (move.piece === 'r') s -= 0.3
  }

  return { score: s, risk }
}

/** Numerically stable softmax over move scores. */
export function policy(chess: Chess, ctx: PolicyContext, temperature = TEMPERATURE): ScoredMove[] {
  const moves = chess.moves({ verbose: true }) as Move[]
  if (moves.length === 0) return []
  if (moves.length === 1) {
    // A forced move needs no scoring — but it still needs its material read.
    // Being obliged to hang a piece is every bit as expensive as choosing to,
    // and a market that quoted zero here would be wrong exactly when the
    // position is at its most brutal.
    const only = moves[0]
    const them = only.color === 'w' ? 'b' : 'w'
    const risk = exposure(chess, only, them, only.color, ctx.fast === true)
    return [{ move: only, score: 0, prob: 1, shed: risk.shed, penalty: risk.penalty }]
  }

  const scored: ScoredMove[] = new Array(moves.length)
  let max = -Infinity
  for (let i = 0; i < moves.length; i += 1) {
    const { score, risk } = scoreMove(chess, moves[i], ctx)
    if (score > max) max = score
    scored[i] = { move: moves[i], score, prob: 0, shed: risk.shed, penalty: risk.penalty }
  }
  let total = 0
  for (const m of scored) {
    m.prob = Math.exp((m.score - max) / temperature)
    total += m.prob
  }
  for (const m of scored) m.prob /= total
  scored.sort((a, b) => b.prob - a.prob)
  return scored
}

/** The square the opponent just captured on, derived from the last move played. */
export function recaptureSquareOf(chess: Chess): string | null {
  const history = chess.history({ verbose: true }) as Move[]
  const last = history[history.length - 1]
  return last && last.captured ? last.to : null
}

/* ------------------------------------------------------------------ */
/* Fast path — SAN-only policy for Monte-Carlo rollouts                */
/* ------------------------------------------------------------------ */

/**
 * `moves({verbose: true})` costs ~1150µs per call because every Move object
 * serialises the FEN before and after itself. `moves()` costs ~110µs. The
 * rollout evaluates tens of thousands of positions per repricing, so it reads
 * what it needs straight out of the SAN string instead — piece, destination,
 * capture and check are all encoded there already.
 *
 * The only thing SAN does not give us is the origin square, which costs us the
 * centralisation *delta* (we use destination centrality alone) and makes the
 * defender count approximate. Both are acceptable inside a sampler.
 */
export interface FastMove {
  san: string
  piece: PieceSymbol
  to: string
  captured: boolean
  check: boolean
  mate: boolean
  prob: number
}

const SAN_RE = /^([KQRBN])?[a-h]?[1-8]?(x)?([a-h][1-8])(?:=([QRBN]))?/
const CASTLE_TO: Record<string, Record<'w' | 'b', string>> = {
  'O-O': { w: 'g1', b: 'g8' },
  'O-O-O': { w: 'c1', b: 'c8' },
}

export function parseSan(san: string, turn: 'w' | 'b'): Omit<FastMove, 'prob'> | null {
  const check = san.endsWith('+')
  const mate = san.endsWith('#')
  const body = check || mate ? san.slice(0, -1) : san

  const castle = CASTLE_TO[body.replace(/0/g, 'O')]
  if (castle) return { san, piece: 'k', to: castle[turn], captured: false, check, mate }

  const m = SAN_RE.exec(body)
  if (!m) return null
  return {
    san,
    piece: (m[1] ? m[1].toLowerCase() : 'p') as PieceSymbol,
    to: m[3],
    captured: Boolean(m[2]),
    check,
    mate,
  }
}

export function fastPolicy(chess: Chess, ctx: PolicyContext, temperature = TEMPERATURE): FastMove[] {
  const sans = chess.moves()
  if (sans.length === 0) return []

  const turn = chess.turn()
  const them = turn === 'w' ? 'b' : 'w'
  const opening = ctx.ply < 20
  const out: FastMove[] = []
  let max = -Infinity

  for (const san of sans) {
    const parsed = parseSan(san, turn)
    if (!parsed) continue
    const { piece, to, captured, check, mate } = parsed
    let s = 0

    if (captured) {
      // Without the origin square we cannot read the victim's type off SAN, so
      // we look it up on the board — en passant lands on an empty square, which
      // correctly falls back to a pawn's value.
      const victim = chess.get(to as Square)
      s += 1.55 * (victim ? VALUE[victim.type] : VALUE.p) - 0.22 * VALUE[piece]
    }
    if (san.includes('=')) s += san.includes('=Q') ? 3.6 : 0.4
    if (mate) s += 12
    else if (check) s += 0.95
    if (piece === 'k' && CASTLE_TO[san.replace(/0/g, 'O').replace(/[+#]$/, '')]) s += opening ? 1.2 : 0.3

    if (piece !== 'k' && chess.isAttacked(to as Square, them)) {
      // A piece always attacks the square it moves to — except a pawn pushing
      // straight ahead — so discount itself from its own defender count.
      const selfDefends = piece !== 'p' || captured ? 1 : 0
      const defenders = chess.attackers(to as Square, turn).length - selfDefends
      const victim = captured ? chess.get(to as Square) : undefined
      const net = VALUE[piece] - (victim ? VALUE[victim.type] : 0)
      s -= defenders <= 0 ? 1.15 * Math.max(0, net) : 0.42 * Math.max(0, net - 1)
    }

    if (piece === 'p') {
      const advance = turn === 'w' ? rankIndex(to) - 1 : 6 - rankIndex(to)
      s += 0.18 * Math.min(advance, 2)
      if (ctx.ply < 16 && CENTRAL_FILES.has(to[0])) s += 0.55
    } else if (piece !== 'k') {
      s += 0.7 * (centrality(to) - 0.45)
    } else {
      s += ctx.ply < 40 ? -0.55 : 0.2
    }

    if (ctx.recaptureSquare && to === ctx.recaptureSquare && captured) s += 1.35

    if (opening) {
      if (piece === 'q') s -= 0.7
      if (piece === 'r') s -= 0.3
    }

    if (s > max) max = s
    out.push({ san, piece, to, captured, check, mate, prob: s })
  }

  let total = 0
  for (const m of out) {
    m.prob = Math.exp((m.prob - max) / temperature)
    total += m.prob
  }
  for (const m of out) m.prob /= total
  return out
}
