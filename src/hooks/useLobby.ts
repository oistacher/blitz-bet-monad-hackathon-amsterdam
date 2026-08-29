import { useEffect, useState } from 'react'

export interface LiveGame {
  id: string
  channel: string
  name: string
  title: string | null
  rating: number | null
  color: string
}

export interface DemoGame {
  id: string
  name: string
  event: string
  speed: string
  white: { name: string; title: string | null; rating: number | null }
  black: { name: string; title: string | null; rating: number | null }
}

export interface Lobby {
  live: LiveGame[]
  demo: DemoGame[]
  liveError: string | null
  loading: boolean
}

/**
 * What is available to trade. Live Lichess TV channels when the API is
 * reachable; bundled replays always, so the app is never a blank screen behind
 * a firewall.
 */
export function useLobby(): Lobby {
  const [lobby, setLobby] = useState<Lobby>({ live: [], demo: [], liveError: null, loading: true })

  useEffect(() => {
    let cancelled = false
    fetch('/api/lobby')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setLobby({ ...data, loading: false })
      })
      .catch((err) => {
        if (!cancelled) {
          setLobby({ live: [], demo: [], liveError: String(err.message || err), loading: false })
        }
      })
    return () => { cancelled = true }
  }, [])

  return lobby
}
