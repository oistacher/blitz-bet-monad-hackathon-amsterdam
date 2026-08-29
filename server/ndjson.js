/**
 * Consume an NDJSON HTTP stream (Lichess speaks this everywhere) and hand each
 * parsed line to `onLine`. Chunk boundaries do not respect newlines, so we keep
 * a carry buffer between reads.
 */
export async function readNdjson(res, onLine, signal) {
  const decoder = new TextDecoder()
  let carry = ''
  for await (const chunk of res.body) {
    if (signal?.aborted) return
    carry += decoder.decode(chunk, { stream: true })
    let nl
    while ((nl = carry.indexOf('\n')) !== -1) {
      const line = carry.slice(0, nl).trim()
      carry = carry.slice(nl + 1)
      if (!line) continue // lichess sends bare newlines as stream keep-alives
      try {
        onLine(JSON.parse(line))
      } catch {
        // A malformed line is never worth killing a live stream over.
      }
    }
  }
  const tail = carry.trim()
  if (tail) {
    try { onLine(JSON.parse(tail)) } catch { /* ignore */ }
  }
}
