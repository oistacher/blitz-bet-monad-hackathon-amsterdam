import { useCallback, useEffect, useState } from 'react'
import type { Claim } from './settlement'

/**
 * The paper book stays the source of truth; this is the mirror that reports
 * every fill to the on-chain custodial market (see README — portfolio.trade is
 * the seam, this is the side that leaves the app). Everything here is
 * fire-and-forget or polled on its own clock: a dead API must never block,
 * delay or break a paper trade.
 */

export interface ChainTradeRequest {
  gameId: string
  claim: Claim
  side: 'buy' | 'sell'
  shares: number
  openedAtPly: number
  settlesAtPly: number
  avgPrice: number
}

export interface ChainLogEntry {
  ts: number
  kind: 'bet' | 'resolve' | 'cancel' | 'claim' | 'create' | 'error'
  marketId: string
  detail: string
  txHash: string | null
}

export interface OnchainState {
  mode: 'live' | 'sim'
  enabled: boolean
  chainId: number | null
  address: string | null
  balanceWei: string | null
  marketAddress: string | null
  log: ChainLogEntry[]
  open: number
  settled: number
  won: number
  collectedWei: string
  stale: boolean
  /** Present when the state was read with ?player=0x… (shared add-on contract). */
  claimableFor?: string[]
}

export interface ChainTradeAck {
  ok: true
  mode: 'live' | 'sim'
  marketId: string
  player: string
  txHash: string | null
  stakeWei: string
}

export interface ChainClaimAck {
  ok: boolean
  claimedWei: string
  txHash: string | null
  mode: 'live' | 'sim'
}

export async function exportChainTrade(req: ChainTradeRequest): Promise<void> {
  try {
    const res = await fetch('/api/onchain/place', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      console.warn(`onchain mirror rejected: ${body?.error ?? res.status}`)
    }
  } catch (err) {
    console.warn('onchain mirror unreachable', err)
  }
}

export async function fetchOnchainState(): Promise<OnchainState | null> {
  try {
    const res = await fetch('/api/onchain/state')
    if (!res.ok) return null
    return (await res.json()) as OnchainState
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* shared add-on contract: /prepare and per-player claimables          */
/* ------------------------------------------------------------------ */

export interface PrepareRequest {
  gameId: string
  claim: Claim
  openedAtPly: number
}

export interface PrepareAck {
  ok: true
  /** Decimal uint256 id, derived exactly like /place derives it. */
  marketId: string
  mode: 'live' | 'sim'
  bettingEndsAt: number
  marketAddress: string | null
}

/**
 * Ask the oracle to guarantee the market before anything is spent on it.
 * Returns null when the API is down or the chain is unreachable (503), which
 * the wallet path treats as "mirror later, do not block the trade".
 */
export async function prepareMarket(req: PrepareRequest): Promise<PrepareAck | null> {
  try {
    const res = await fetch('/api/onchain/prepare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      console.warn(`onchain prepare rejected: ${body?.error ?? res.status}`)
      return null
    }
    return (await res.json()) as PrepareAck
  } catch (err) {
    console.warn('onchain prepare unreachable', err)
    return null
  }
}

/** Markets this address staked on and can now claim itself (wallet path). */
export async function fetchClaimableFor(player: string): Promise<string[]> {
  try {
    const res = await fetch(`/api/onchain/state?player=${encodeURIComponent(player)}`)
    if (!res.ok) return []
    const body = (await res.json()) as OnchainState
    return body.claimableFor ?? []
  } catch {
    return []
  }
}

export async function requestClaim(): Promise<ChainClaimAck | null> {
  try {
    const res = await fetch('/api/onchain/claim', { method: 'POST' })
    if (!res.ok) return null
    return (await res.json()) as ChainClaimAck
  } catch {
    return null
  }
}

/**
 * Poll the mirror every 3s. Starts at null (bar hidden) and stays at the last
 * good read when the API drops out, so the strip does not flicker on retries.
 */
export function useOnchainState(): { state: OnchainState | null; refresh: () => Promise<void> } {
  const [state, setState] = useState<OnchainState | null>(null)

  const refresh = useCallback(async () => {
    const next = await fetchOnchainState()
    if (next) setState(next)
  }, [])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => { void refresh() }, 3000)
    return () => clearInterval(timer)
  }, [refresh])

  return { state, refresh }
}