import { useEffect, useState } from 'react'
import {
  MONAD_CHAIN_ID,
  claimMarketOnChain,
  connectWallet,
  ensureMonadChain,
  fetchWalletBalance,
  marketExists,
  useWallet,
} from '../lib/wallet'

/**
 * The chain end of the top bar.
 *
 * Disconnected it is one button; connected it is the wallet's identity, its
 * MON balance, and — once the board has settled something in the wallet's
 * favour — a claim button that pulls the payouts. The paper balance next to
 * it stays the app's truth; this pill is the on-chain mirror of it, and it
 * never blocks a trade.
 */

export interface ClaimableMarket {
  marketId: string
  label: string
}

export interface WalletPillProps {
  claimable: ClaimableMarket[]
  onClaimed: (marketId: string) => void
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

export function WalletPill({ claimable, onClaimed }: WalletPillProps) {
  const wallet = useWallet()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [balanceWei, setBalanceWei] = useState<string | null>(null)

  // The balance is display only, so it polls rather than watches.
  useEffect(() => {
    if (!wallet.account) {
      setBalanceWei(null)
      return
    }
    let alive = true
    const pull = async () => {
      const wei = await fetchWalletBalance(wallet.account as string)
      if (alive && wei !== null) setBalanceWei(wei)
    }
    void pull()
    const timer = setInterval(pull, 8000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [wallet.account, wallet.chainId])

  const connect = async () => {
    setBusy(true)
    setError(null)
    try {
      await connectWallet()
      await ensureMonadChain()
    } catch (err) {
      setError(String((err as { message?: string } | null)?.message ?? err))
    } finally {
      setBusy(false)
    }
  }

  // Claims run one after another: each is its own transaction, and a market
  // whose resolve has not landed yet answers NothingToClaim — that one stays
  // in the list for the next click rather than being dropped.
  const claimAll = async () => {
    setBusy(true)
    setError(null)
    let pending = 0
    try {
      for (const m of claimable) {
        try {
          const hash = await claimMarketOnChain(m.marketId)
          if (hash || !(await marketExists(m.marketId))) onClaimed(m.marketId)
          else pending += 1
        } catch (err) {
          pending += 1
          console.warn(`[chain] claim ${m.marketId}: ${String((err as { message?: string } | null)?.message ?? err)}`)
        }
      }
    } finally {
      setBusy(false)
      // A market claims as nothing until its resolve lands, up to a minute
      // after the board answered — say so instead of silently doing nothing.
      if (pending > 0) setError(`${pending} still resolving — try again in a minute`)
    }
  }

  if (!wallet.account) {
    return (
      <span className="chain">
        <button type="button" className="chain__connect" onClick={connect} disabled={busy} title={error ?? undefined}>
          {busy ? 'connecting…' : error ? 'retry wallet' : 'connect wallet'}
        </button>
      </span>
    )
  }

  const wrongChain = wallet.chainId !== null && wallet.chainId !== MONAD_CHAIN_ID
  const mon = balanceWei === null ? null : (Number(BigInt(balanceWei) / 1_000_000_000_000n) / 1_000_000).toFixed(4)

  return (
    <span className="chain">
      {wrongChain ? (
        <button
          type="button"
          className="chain__warn"
          onClick={connect}
          disabled={busy}
          title="Switch back to Monad testnet"
        >
          wrong chain
        </button>
      ) : (
        <>
          <span className="chain__id" title={`${wallet.account} on Monad testnet ${MONAD_CHAIN_ID}`}>
            <span className="chain__dot" aria-hidden="true" />
            {short(wallet.account)}
          </span>
          {/* The one balance the app shows: the wallet's own MON, live. */}
          {mon !== null && (
            <span className="wallet">
              <span className="wallet__label">balance</span>
              <span className="wallet__value">{mon} MON</span>
            </span>
          )}
        </>
      )}
      {claimable.length > 0 && (
        <button
          type="button"
          className="chain__claim"
          onClick={claimAll}
          disabled={busy || wrongChain}
          title={error ?? undefined}
        >
          {busy ? 'claiming…' : `claim ${claimable.length}`}
        </button>
      )}
      {error && claimable.length > 0 && <span className="chain__note">{error}</span>}
    </span>
  )
}
