/// <reference lib="webworker" />
import { Chess } from 'chess.js'
import {
  DEFAULT_PLAYOUTS,
  HORIZON_BUCKETS,
  captureMarket,
  horizonOutcomes,
  horizonRollout,
  pieceMarket,
  type Outcome,
} from '../lib/markets'

/**
 * All pricing runs here so that a repricing — up to ~700 Monte-Carlo playouts —
 * never stalls the board animation or the order book.
 *
 * The rollout is streamed in batches rather than returned once: the first
 * estimate lands in ~150ms and tightens from there, and a position arriving
 * mid-computation simply supersedes the request instead of waiting it out.
 */

export interface PriceRequest {
  type: 'price'
  requestId: number
  fen: string
  ply: number
  /** Which player's piece market to quote. */
  pieceFor: 'w' | 'b'
  playouts?: number
}

export type PriceResponse =
  | {
      type: 'instant'
      requestId: number
      capture: Outcome[]
      piece: Outcome[]
      pieceDepth: 1 | 2
      pieceCoverage: number
      legalMoves: number
      gameOver: boolean
    }
  | {
      type: 'horizon'
      requestId: number
      horizon: Outcome[]
      playouts: number
      mateShare: number
      done: boolean
    }

const BATCH = 100

/** xoroshiro-lite. Seeded per request so the same position prices the same. */
function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function seedFrom(fen: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < fen.length; i += 1) {
    h ^= fen.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

let current = 0

const post = (msg: PriceResponse) => (self as unknown as Worker).postMessage(msg)

self.onmessage = (event: MessageEvent<PriceRequest>) => {
  const req = event.data
  if (req.type !== 'price') return
  current = req.requestId

  const chess = new Chess(req.fen)
  const gameOver = chess.isGameOver()
  const legalMoves = chess.moves().length

  // Markets 1 and 2 are closed-form over the exact policy — a few milliseconds.
  const capture = gameOver ? [] : captureMarket(chess, req.ply)
  const piece = gameOver
    ? { outcomes: [] as Outcome[], depth: 1 as const, coverage: 0 }
    : pieceMarket(chess, req.ply, req.pieceFor)

  post({
    type: 'instant',
    requestId: req.requestId,
    capture,
    piece: piece.outcomes,
    pieceDepth: piece.depth,
    pieceCoverage: piece.coverage,
    legalMoves,
    gameOver,
  })

  if (gameOver) {
    // A finished game has nothing left to quote. Returning an empty set lets
    // every card render its settled state instead of pricing a check that can
    // no longer happen.
    post({ type: 'horizon', requestId: req.requestId, horizon: [], playouts: 0, mateShare: 0, done: true })
    return
  }

  // Market 3 streams: batch, post, yield, repeat — cancelled by a newer request.
  const target = req.playouts ?? DEFAULT_PLAYOUTS
  const rng = mulberry32(seedFrom(req.fen))
  const totals: Record<string, number> = {}
  for (const b of HORIZON_BUCKETS) totals[b.id] = 0
  let done = 0
  let mates = 0

  const step = () => {
    if (current !== req.requestId) return // a newer position arrived; abandon
    const n = Math.min(BATCH, target - done)
    const batch = horizonRollout(req.fen, req.ply, n, rng)
    for (const b of HORIZON_BUCKETS) totals[b.id] += batch.counts[b.id]
    mates += batch.mateShare * n
    done += n
    post({
      type: 'horizon',
      requestId: req.requestId,
      horizon: horizonOutcomes(totals, done),
      playouts: done,
      mateShare: mates / done,
      done: done >= target,
    })
    if (done < target) setTimeout(step, 0)
  }
  step()
}
