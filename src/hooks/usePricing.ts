import { useEffect, useMemo, useRef, useState } from 'react'
import type { Outcome } from '../lib/markets'
import type { PriceRequest, PriceResponse } from '../workers/pricing.worker'

export interface Pricing {
  capture: Outcome[]
  piece: Outcome[]
  pieceDepth: 1 | 2
  pieceCoverage: number
  horizon: Outcome[]
  playouts: number
  mateShare: number
  converged: boolean
  legalMoves: number
  gameOver: boolean
  /** True while the first estimate for this position is still outstanding. */
  pending: boolean
}

const EMPTY: Pricing = {
  capture: [],
  piece: [],
  pieceDepth: 1,
  pieceCoverage: 1,
  horizon: [],
  playouts: 0,
  mateShare: 0,
  converged: false,
  legalMoves: 0,
  gameOver: false,
  pending: true,
}

/**
 * Price the current position off the main thread. Every FEN change supersedes
 * the previous request; the worker checks the id between rollout batches and
 * drops stale work rather than finishing it into the void.
 */
export function usePricing(fen: string, ply: number, pieceFor: 'w' | 'b'): Pricing {
  const [pricing, setPricing] = useState<Pricing>(EMPTY)
  const workerRef = useRef<Worker | null>(null)
  const requestId = useRef(0)

  useEffect(() => {
    const worker = new Worker(new URL('../workers/pricing.worker.ts', import.meta.url), {
      type: 'module',
    })
    workerRef.current = worker

    worker.onmessage = (event: MessageEvent<PriceResponse>) => {
      const msg = event.data
      if (msg.requestId !== requestId.current) return
      setPricing((prev) =>
        msg.type === 'instant'
          ? {
              ...prev,
              capture: msg.capture,
              piece: msg.piece,
              pieceDepth: msg.pieceDepth,
              pieceCoverage: msg.pieceCoverage,
              legalMoves: msg.legalMoves,
              gameOver: msg.gameOver,
              pending: false,
            }
          : {
              ...prev,
              horizon: msg.horizon,
              playouts: msg.playouts,
              mateShare: msg.mateShare,
              converged: msg.done,
            },
      )
    }

    return () => {
      worker.terminate()
      workerRef.current = null
    }
  }, [])

  useEffect(() => {
    const worker = workerRef.current
    if (!worker || !fen) return
    requestId.current += 1
    setPricing((prev) => ({ ...prev, pending: true, converged: false, playouts: 0 }))
    const req: PriceRequest = { type: 'price', requestId: requestId.current, fen, ply, pieceFor }
    worker.postMessage(req)
  }, [fen, ply, pieceFor])

  return useMemo(() => pricing, [pricing])
}
