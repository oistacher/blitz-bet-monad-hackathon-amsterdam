import { Chess } from 'chess.js'
import { VALUE, policy, type ScoredMove } from '../src/lib/policy.ts'
import { isBlunder, marketsFor, horizonRollout, horizonOutcomes } from '../src/lib/markets.ts'
import type { Outcome } from '../src/lib/markets.ts'

function mulberry32(a: number) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pct = (x: number) => (x * 100).toFixed(1).padStart(5) + '%'
/** Material a move expects to shed, net of whatever it took on the way in. */
const net = (m: ScoredMove) => m.shed - (m.move.captured ? VALUE[m.move.captured] : 0)

const positions: [string, string][] = [
  ['opening start', new Chess().fen()],
  ['after 1.e4 e5 2.Nf3 Nc6 3.Bb5', 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3'],
  ['tactical: Legal trap-ish', 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R b KQkq - 0 4'],
  ['queen hanging en prise', 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'],
  ['forced: in check', 'rnbqkbnr/ppp2ppp/8/3pp3/6P1/5P2/PPPPP2P/RNBQKBNR w KQkq - 0 3'],
  // The queen is out early and attacked: several of her moves walk onto a
  // square the knight or a pawn covers, which is what the blunder book is for.
  ['Scandinavian, queen loose on d5', 'rnb1kbnr/ppp1pppp/8/3q4/8/2N5/PPPP1PPP/R1BQKBNR b KQkq - 1 3'],
  ['quiet middlegame', 'r2q1rk1/pp2ppbp/2np1np1/2p5/2P1P3/2N2N1P/PPQB1PP1/R3KB1R b KQ - 0 10'],
]

for (const [name, fen] of positions) {
  const c = new Chess(fen)
  const t0 = performance.now()
  const pol = policy(c, { ply: c.moveNumber() * 2, recaptureSquare: null })
  const t1 = performance.now()
  console.log(`\n=== ${name} ===  (${c.turn() === 'w' ? 'White' : 'Black'} to move, ${pol.length} legal, policy ${(t1 - t0).toFixed(1)}ms)`)
  console.log('  top moves:', pol.slice(0, 5).map((m) => `${m.move.san} ${pct(m.prob)}`).join('  '))
  // Which moves the blunder book is counting, and the material each expects to
  // drop. Their policy probabilities are not worth printing — they are all a
  // rounding error, which is the whole reason that book is priced off a
  // reweighting rather than off the policy directly.
  const bad = pol.filter((m) => isBlunder(c, m.move))
  console.log('  blunders:', bad.length === 0 ? 'none'
    : bad.slice(0, 6).map((m) => `${m.move.san} −${net(m).toFixed(1)}`).join('  ')
      + (bad.length > 6 ? `  (+${bad.length - 6} more)` : ''))
  for (const col of ['w', 'b'] as const) {
    const t2 = performance.now()
    const mk = marketsFor(c, 10, col)
    const t3 = performance.now()
    console.log(`  ${col} capture:`, mk.capture.map((o: Outcome) => `${o.label} ${pct(o.fair)}`).join('  '))
    console.log(`  ${col} blunder:`, mk.blunder.map((o: Outcome) => `${o.label} ${pct(o.fair)}`).join('  '),
      mk.blunder[0]?.squares?.length ? `| ${mk.blunder[0].squares.join(',')}` : '')
    console.log(`  ${col} piece  (depth ${mk.depth}, cov ${pct(mk.coverage)}, ${(t3 - t2).toFixed(0)}ms):`,
      mk.piece.map((o: Outcome) => `${o.label}${pct(o.fair)}`).join(' '),
      '| sum', mk.piece.reduce((a: number, o: Outcome) => a + o.fair, 0).toFixed(3))
  }
  const t4 = performance.now()
  const roll = horizonRollout(fen, 10, 400, mulberry32(42))
  const t5 = performance.now()
  console.log(`  M3 horizon (400 playouts, ${(t5 - t4).toFixed(0)}ms, mate ${pct(roll.mateShare)}):`,
    horizonOutcomes(roll.counts, roll.playouts).map((o) => `${o.label} ${pct(o.fair)}`).join('  '))
}
