import { useEffect, useMemo, useRef, useState } from 'react'
import type { ColorMarkets, Outcome } from '../lib/markets'
import type { PriceRequest, PriceResponse } from '../workers/pricing.worker'

export interface Pricing {
  /** Capture, blunder and piece books for each player, quoted every tick. */
  white: ColorMarkets
  black: ColorMarkets
  /** The one market that belongs to the position rather than to a player. */
  horizon: Outcome[]
  playouts: number
  mateShare: number
  converged: boolean
  legalMoves: number
  gameOver: boolean
  /** True while the first estimate for this position is still outstanding. */
  pending: boolean
}

const SHUT: ColorMarkets = { capture: [], blunder: [], piece: [], depth: 1, coverage: 0 }

const EMPTY: Pricing = {
  white: SHUT,
  black: SHUT,
  horizon: [],
  playouts: 0,
  mateShare: 0,
  converged: false,
  legalMoves: 0,
  gameOver: false,
  pending: true,
}

/** Every outcome currently quoted, for marking open positions to the model. */
export function allOutcomes(pricing: Pricing): Outcome[] {
  return [
    ...pricing.white.capture,
    ...pricing.white.blunder,
    ...pricing.white.piece,
    ...pricing.black.capture,
    ...pricing.black.blunder,
    ...pricing.black.piece,
    ...pricing.horizon,
  ]
}

/**
 * Price the current position off the main thread. Every FEN change supersedes
 * the previous request; the worker checks the id between rollout batches and
 * drops stale work rather than finishing it into the void.
 */
export function usePricing(fen: string, ply: number): Pricing {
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
              white: msg.white,
              black: msg.black,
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
    const req: PriceRequest = { type: 'price', requestId: requestId.current, fen, ply }
    worker.postMessage(req)
  }, [fen, ply])

  return useMemo(() => pricing, [pricing])
}
