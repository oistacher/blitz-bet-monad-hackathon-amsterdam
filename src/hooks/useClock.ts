import { useEffect, useState } from 'react'

/**
 * Tick a server-stamped clock locally between updates.
 *
 * The feed only reports a clock when a move is played, which on a classical
 * game can be minutes apart. Counting down from the last stamp keeps the
 * display alive without drifting: every server frame resets the anchor, so
 * error can never accumulate past one move.
 */
export function useTickingClock(
  seconds: number | null,
  stampedAt: number,
  running: boolean,
): number | null {
  const [now, setNow] = useState(() => performance.now())

  useEffect(() => {
    if (!running || seconds === null) return
    const id = setInterval(() => setNow(performance.now()), 250)
    return () => clearInterval(id)
  }, [running, seconds])

  if (seconds === null) return null
  if (!running) return seconds
  return Math.max(0, seconds - (now - stampedAt) / 1000)
}

export function formatClock(seconds: number | null): string {
  if (seconds === null) return '—:—'
  const total = Math.max(0, Math.floor(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  // Under ten seconds every tenth matters, and showing it signals urgency.
  if (seconds < 10) return `${seconds.toFixed(1)}`
  return `${m}:${String(s).padStart(2, '0')}`
}
