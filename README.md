# BlitzBet

A live chess prediction market on Monad. The lobby is a wall of live lichess
games and bundled replays, each card quoting a winner market; open one and
the board sits between two rails of per-player markets, all repriced on
every move. Connect a wallet and every fill is mirrored to a parimutuel
vault on Monad testnet — created, resolved and claimed from the browser.

![BlitzBet — a live game](docs/screenshot.png)

## The markets

| Market | Outcomes | How it is priced |
| --- | --- | --- |
| **Winner** | White / Draw / Black | Elo prior + per-speed draw rate + material, in log-odds |
| **Capture** (per player) | Yes / No | Policy mass on moves that take something |
| **Blunder** (per player) | Yes / No | Blindness-mixture over moves that shed > 2 pawns net |
| **Piece** (per player) | ♙ ♘ ♗ ♖ ♕ ♔ | Policy mass grouped by moving piece |
| **Next check** | 1–2 / 3–5 / 6–10 / 11+ plies | Monte-Carlo rollout to the next check or mate |

Both players' books are quoted on every tick. The player not on turn is
priced through the opponent's reply — two plies out, every reply the side to
move might play weighted by how likely it is, mixed into one distribution —
and that rail wears a `2-PLY` badge, because it is genuinely wider than the
one-ply book across the board.

![The lobby](docs/lobby.png)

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
| `VITE_MARKET_ADDRESS` | deployed vault | ParimutuelMarket address the browser signs against |
| `VITE_MONAD_RPC_URL` | `https://testnet-rpc.monad.xyz` | Public RPC for read-only calls |
| `VITE_STAKE_WEI` | `100000000000000` | Wei staked per fill (0.0001 MON — kept tiny on purpose) |
| `ONCHAIN_API` | `0` | `1` mounts the old custodial `/api/onchain/*` fallback |

### When lichess.org is not reachable

The game picker always offers four bundled games — the Immortal, the Opera
Game, the Evergreen, and Kasparov–Topalov — replayed over the *same* SSE
envelope the live feed uses. Nothing in the client knows the difference; only
the `REPLAY` badge in the header does. That is what makes the app demoable on
a locked-down network, and it is also how the pricing was developed.

Lichess serves `Access-Control-Allow-Origin` on its API, so a fully static
build could stream games straight from the browser; the Express server stays
as the relay so the demo works identically in dev and production.

## Layout

```
server/          Express: Lichess NDJSON → SSE, plus the replay driver
  lichess.js     endpoints, headers, backoff — the lobby's second hop for ratings
  position.js    FEN normalisation — the TV feed and the game stream disagree
  demo.js        PGN → per-ply frames with plausible clocks
  onchain.js     legacy custodial mirror — kept for reference, not mounted
contracts/       ParimutuelMarket.sol (Foundry) — the frozen binary vault
src/lib/         policy.ts · markets.ts · book.ts · portfolio.ts · winner.ts · settlement.ts · wallet.ts
src/workers/     pricing.worker.ts — everything expensive, off the main thread
src/components/  Board · Pieces · Market · Lobby · Header · WalletPill · Result · …
scripts/         bench.ts · wallet_e2e.mjs — model output; the browser-oracle loop against anvil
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
the UI above it changing. And it did.

## On chain

Every position is mirrored onto a binary parimutuel vault on Monad
(`contracts/src/ParimutuelMarket.sol`, Foundry — one contract, frozen): each
question is one binary market with YES/NO pools — "does White's next move
capture?", "does Black blunder?", "is the moving piece X?", "does the next
check land in this window?", "does White win?". A bet on *no* is a NO stake
in the same pool as the *yes* money, not a market of its own, and a sell maps
to the complement the same way — that is what makes it a parimutuel rather
than a pile of one-sided pots.

`marketId` is a 64-bit truncate of `keccak(gameId | ply | claimKey)` where
the ply is the one the question is *about*: per-move claims key on the ply of
the move that answers them (a two-ply bet placed before the reply and a
one-ply bet placed after it join the same pool), a check-horizon window keys
on the ply it opened from, and the winner market keys on ply 0 — one pool per
game per outcome, shared by the lobby and the game page.

The demo is **serverless**: your MetaMask wallet is the vault's oracle. The
browser signs every on-chain op itself — `createMarket` the moment a bet needs
a market, `placeBet{value}` with your own wei, `resolveMarket` the moment the
board answers (the same settlement rules as the paper book), and `claimReward`
to pull your payout. The Express server only serves the chess feed
(Lichess → SSE + bundled replays); it never holds a key.

The vault is deployed on Monad testnet (chain 10143) with your wallet as the
oracle — see `shared/deployment.json`. The frontend reads the vault address
from `VITE_MARKET_ADDRESS` (default: the deployed address) and the RPC from
`VITE_MONAD_RPC_URL` (default: `https://testnet-rpc.monad.xyz`).

The oracle is a single address (plus the owner as fallback): only that wallet
can create, resolve and cancel markets, so the demo runs on the team wallet.
Any other wallet can still `placeBet` and `claimReward` against markets the
oracle opens. To hand the oracle to a different wallet, the owner calls
`setOracle`, or redeploy with `contracts/script/Deploy.s.sol`.

```bash
npm run dev          # feed + app; connect MetaMask to bet on-chain
```

Each bet costs gas (a `createMarket` + `placeBet` pair, then a `resolveMarket`
and a `claimReward` when it settles). Markets resolve ~60s after they open —
the betting window is fixed at creation and cannot be extended. The paper book
above the bar is always the app's truth; the on-chain mirror is best-effort
and never blocks a trade.

Demo-scope honesty, so nobody is surprised on stage: the claim list lives in
React state and does not survive a reload (unclaimed payouts stay on the
vault — `getClaimable` still reports them); a game left before it ends stops
settling, so its open markets sit on the vault until the oracle cancels them
by hand; and a lobby bet on a live game only ever settles if somebody keeps
that game's page open to the end.

The old custodial mirror (`server/onchain.js` + `/api/onchain/*`) is kept as a
fallback but gated behind `ONCHAIN_API=1`; it is off by default.
`scripts/wallet_e2e.mjs` proves the browser-oracle loop against anvil:
create → placeBet → resolve → claim, all signed from wallet clients.
