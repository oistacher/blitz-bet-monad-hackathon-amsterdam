import { useCallback, useEffect, useState } from 'react'

/**
 * A router in twenty lines, because two routes do not justify a dependency.
 *
 * The server already falls through to index.html for anything that is not
 * /api, so a deep link into a game survives a reload.
 */
export interface Route {
  path: string
  go: (next: string) => void
}

export function useRoute(): Route {
  const [path, setPath] = useState(() => window.location.pathname)

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const go = useCallback((next: string) => {
    if (next === window.location.pathname) return
    window.history.pushState(null, '', next)
    setPath(next)
    window.scrollTo(0, 0)
  }, [])

  return { path, go }
}

/** `/game/live/abc123` → `{ source: 'live', id: 'abc123' }` */
export function parseGamePath(path: string): { source: 'live' | 'demo'; id: string } | null {
  const m = /^\/game\/(live|demo)\/([\w-]+)$/.exec(path)
  return m ? { source: m[1] as 'live' | 'demo', id: m[2] } : null
}

export const streamPathFor = (source: 'live' | 'demo', id: string) =>
  source === 'live' ? `/api/stream/game/${id}` : `/api/stream/demo/${id}`
