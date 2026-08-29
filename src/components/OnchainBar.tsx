import { useEffect, useState } from 'react'
import {
  MONAD_CHAIN_ID,
  claimMarketOnChain,
  connectWallet,
  ensureMonadChain,
  fetchWalletBalance,
  useWallet,
} from '../lib/wallet'

/**
 * One-line readout of the wallet-oracle path. Wallet mode is the only chain
 * mode: a connected MetaMask is the vault's oracle, so it creates, resolves and
 * cancels markets, and every paper fill mirrors to the vault only while a
 * wallet is joined. The paper book above it is still the app's truth.
 *
 * The bar is purely client-side — it never asks the server for chain state.
 */

export interface ClaimableMarket {
  marketId: string
  won: boolean
}

const short = (addr: string) => (addr.length <= 12 ? addr : `${addr.slice(0, 6)}…${addr.slice(-4)}`)

/* No injected provider => the wallet join is not offered at all. */
const hasProvider = typeof window !== 'undefined' && window.ethereum !== undefined

/** Wei to a compact MON figure; the demo stakes are sub-cent. */
const mon = (wei: string | null) => {
  if (wei === null) return '—'
  return `${(Number(wei) / 1e18).toFixed(4)} MON`
}

interface OnchainBarProps {
  /** Paper positions still open — the on-chain markets they mirror. */
  openCount: number
  /** Settled positions whose vault market still owes the wallet a payout. */
  claimable: ClaimableMarket[]
  onClaimed: (marketId: string) => void
}

export function OnchainBar({ openCount, claimable, onClaimed }: OnchainBarProps) {
  const wallet = useWallet()
  const [walletError, setWalletError] = useState<string | null>(null)
  const [balance, setBalance] = useState<string | null>(null)
  const [claiming, setClaiming] = useState(false)

  // Native balance of the wallet, polled on its own clock.
  useEffect(() => {
    if (!wallet.account) {
      setBalance(null)
      return
    }
    let alive = true
    const poll = async () => {
      const next = await fetchWalletBalance(wallet.account as string)
      if (alive) setBalance(next)
    }
    void poll()
    const timer = setInterval(() => { void poll() }, 8000)
    return () => { alive = false; clearInterval(timer) }
  }, [wallet.account])

  const connect = async () => {
    setWalletError(null)
    try {
      await connectWallet()
      await ensureMonadChain()
    } catch (err) {
      setWalletError(String((err as { message?: string } | null)?.message ?? err))
    }
  }

  // Pull every settled market's payout. NothingToClaim/AlreadyClaimed reverts
  // are success — a market whose resolve has not landed yet just stays in the
  // list for the next click.
  const claimAll = async () => {
    if (claiming) return
    setClaiming(true)
    try {
      for (const m of claimable) {
        try {
          const hash = await claimMarketOnChain(m.marketId)
          if (hash) {
            console.info(`[wallet] claimed ${m.marketId} · tx ${hash}`)
            onClaimed(m.marketId)
          }
        } catch (err) {
          console.warn(`wallet claim failed for ${m.marketId}`, err)
        }
      }
    } finally {
      setClaiming(false)
    }
  }

  const wrongChain = wallet.chainId !== null && wallet.chainId !== MONAD_CHAIN_ID

  return (
    <div className="onchainbar">
      <span className="onchainbar__label">on-chain</span>
      <span className="onchainbar__value">testnet {wallet.chainId ?? MONAD_CHAIN_ID}</span>
      <span className="onchainbar__sep">·</span>
      {wallet.account ? (
        <>
          <span className="onchainbar__addr" title={wallet.account}>{short(wallet.account)}</span>
          <span className="onchainbar__sep">·</span>
          <span
            className={wrongChain ? 'onchainbar__warn' : undefined}
            title={wrongChain ? 'wallet is on the wrong chain — switch to 10143' : `chain ${wallet.chainId ?? '?'}`}
          >
            chain {wallet.chainId ?? '?'}
          </span>
        </>
      ) : (
        <>
          <span className="onchainbar__addr">no wallet</span>
          {hasProvider && (
            <>
              <span className="onchainbar__sep">·</span>
              <button type="button" className="onchainbar__claim" onClick={() => { void connect() }}>
                connect MetaMask
              </button>
            </>
          )}
        </>
      )}
      {walletError && <span className="onchainbar__warn">{walletError}</span>}
      <span className="onchainbar__sep">·</span>
      <span title={balance ?? ''}>{mon(balance)}</span>
      <span className="onchainbar__sep">·</span>
      <span>{openCount} open</span>
      <span className="onchainbar__sep">·</span>
      <span>{claimable.length} settled</span>
      <span className="onchainbar__spacer" />
      <button
        type="button"
        className="onchainbar__claim"
        onClick={() => { void claimAll() }}
        disabled={claiming || claimable.length === 0}
      >
        claim{claimable.length > 0 ? ` (${claimable.length})` : ''}
      </button>
    </div>
  )
}
