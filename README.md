# Gambit

A live chess prediction market. The left half of the screen is a game; the
right half is three markets priced continuously on it.

![Gambit](docs/screenshot.png)

## The markets

| Market | Outcomes | How it is priced |
| --- | --- | --- |
| **Capture** | Yes / No | Policy mass on moves that take something |
| **Piece** | ♙ ♘ ♗ ♖ ♕ ♔ | Policy mass grouped by moving piece, for either player |
| **Next check** | 1–2 / 3–5 / 6–10 / 11+ plies | Monte-Carlo rollout to the next check or mate |

The **Piece** market has a toggle for whose move you are betting on. When you
pick the player who is *not* to move, the market reprices two plies out —
every reply the side to move might play, weighted by how likely it is, mixed
into one distribution. The card says so, because that market is genuinely
wider than the one-ply market beside it.

## How the prices are made

There is no engine. A chess engine answers "what is the *best* move", and the
market settles on "what is the move that *gets played*" — at a given rating
those are different questions, and the second one is the one worth pricing.

So the model is a hand-tuned policy over `chess.js`: MVV-LVA on captures, a
check bonus, a hanging-piece penalty that plays the move and asks whether the
destination is defended, recapture pull, opening development, centre control —
scored in pawns, then softmaxed. `npm run bench` prints the distribution for a
handful of positions, which is how the weights were tuned.

Markets 1 and 2 read straight off that policy. Market 3 samples from it: a few
hundred playouts to a ten-ply horizon, recording where the first check lands.
That runs in a Web Worker in batches, so the first estimate arrives in about a
sixth of a second and tightens from there while the board keeps animating.

Every price is then shrunk toward an empirical base rate — captures are about
13% of moves, and pieces move with a known frequency. A policy this simple is
more confident than it has earned; the shrink is what a market maker does with
a weak signal, and it keeps every quote inside (0, 1) rather than clamping one
that escaped.

The book around each price is synthetic but well-behaved: never crossed, never
outside 1–99¢, wider where the outcome is a coin flip, and seeded from the
position so a level's size does not flicker between renders.

**Edge** is the gap between the model's fair value and the touch. The rail
under each market draws the spread as a segment and the fair value as a
needle — when the needle is outside the segment, the coloured span between
them *is* the edge.

## Running it

```bash
npm install
npm run dev          # api on :8787, app on http://localhost:5173
```

Production:

```bash
npm run build && npm start   # everything on http://localhost:8787
```

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `8787` | API and, in production, the app |
| `LICHESS_TOKEN` | — | Optional. Lifts the anonymous rate limit |
| `DEMO_TICK_MS` | `4200` | Seconds per move in replay mode |

### When lichess.org is not reachable

The game picker always offers four bundled games — the Immortal, the Opera
Game, the Evergreen, and Kasparov–Topalov — replayed over the *same* SSE
envelope the live feed uses. Nothing in the client knows the difference; only
the `REPLAY` badge in the header does. That is what makes the app demoable on
a locked-down network, and it is also how the pricing was developed.

## Layout

```
server/          Express: Lichess NDJSON → SSE, plus the replay driver
  lichess.js     endpoints, headers, backoff
  position.js    FEN normalisation — the TV feed and the game stream disagree
  demo.js        PGN → per-ply frames with plausible clocks
src/lib/         policy.ts · markets.ts · book.ts · portfolio.ts
src/workers/     pricing.worker.ts — everything expensive, off the main thread
src/components/  Board · Pieces · Market · OrderBook · EdgeMeter · …
scripts/bench.ts model output for a set of reference positions
```

No CDN and no web fonts: the piece set is drawn in `src/components/Pieces.tsx`,
and the type is the system stack throughout.

## Settlement

These markets resolve every move, not at the end of the game, so each position
records what would answer it and when: a capture bet settles on the next ply,
a piece bet on the next ply of the player it was written on (two plies out if
that player is not to move), and a horizon bet the moment a check lands or the
window closes. Winners pay 100¢ a share, losers nothing, and the tape under
the positions panel says why.

The fill itself is still paper — `src/lib/portfolio.ts` is the seam, written in
shares, average price and mark-to-market, so an on-chain fill slots in without
the UI above it changing.
