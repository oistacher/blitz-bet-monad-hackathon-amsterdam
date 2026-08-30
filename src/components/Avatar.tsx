/**
 * A generated identity mark, one per player.
 *
 * We have no photographs of these people and no standing to invent any, so the
 * avatar cannot pretend to be a portrait — a rendered face beside a real
 * lichess handle would be a claim about a real person that we cannot back. What
 * it can honestly be is a *mark*: something derived from the handle itself,
 * identical on every card and across every reload, that gives a name a shape to
 * be recognised by while staying obviously machine-made. Identicons, Vercel's
 * avatars and Stripe's generated marks all take the same way out, and all of
 * them stay abstract for the same reason.
 *
 * The form is a two-tone geometric field: a pale ground, one bold figure drawn
 * from a fixed set of eight, turned in eighths of a rotation. That is a
 * deliberate choice against a GitHub-style 5×5 cell grid. The lobby puts forty
 * of these on screen at once, inches from an actual chessboard, and a wall of
 * five-pixel checkered cells reads as static — worse, it reads as *board*, and
 * the board is the one thing on this page entitled to look like a grid. A
 * single large shape still carries plenty of identity at 28px and stays quiet.
 *
 * The colour constraint is the harder half, and it is a constraint on chroma
 * rather than on hue. The only colours that mean anything on a card are the
 * probability rails; an avatar as saturated as those bars would compete for the
 * same attention while carrying no information at all. So every hue below is a
 * dimmed relative of an accent already in the token sheet, at roughly half its
 * parent's chroma, and the figure is always paired with a wash of itself — two
 * marks side by side differ in hue, never in loudness.
 */

export interface AvatarHue {
  /** The figure: full strength for this set, still well short of an accent. */
  ink: string
  /** The ground behind it — the same hue washed out to about an eighth. */
  tint: string
}

/**
 * Six hues, each descended from an accent already defined on :root — --p-high
 * #30a159, --accent #4071f3, --p-mid #ff9900, --p-low #e23939 — with an indigo
 * and a teal filling the gaps between them so the set spans the wheel without
 * ever leaving the family the page already uses.
 *
 * Every ink sits at 26–51% saturation and 39–51% lightness, which is close to
 * half the chroma of the accent it comes from. Hand-picked rather than swept:
 * an hsl() walk puts neon at one end of the range and pastel candy at the
 * other, and the entire point is that twenty of these read as one set.
 */
export const AVATAR_PALETTE: readonly AvatarHue[] = [
  { ink: '#3d8a5f', tint: '#e6f0ea' }, // moss — --p-high, taken off the signal
  { ink: '#4d6fa8', tint: '#e8ecf4' }, // slate blue — --accent, calmed right down
  { ink: '#b9853d', tint: '#f6efe6' }, // ochre — --p-mid, taken off the neon
  { ink: '#b0554e', tint: '#f5e9e8' }, // clay — --p-low, taken off the alarm
  { ink: '#6a62a3', tint: '#ecebf3' }, // indigo — the gap past the blue
  { ink: '#3d8791', tint: '#e6eff1' }, // teal — the gap between blue and moss
]

/**
 * Anonymous and unnamed players get the neutral ramp verbatim (--text-3 on a
 * shade of --surface-3). Deliberately the lowest-contrast pair in the file: an
 * unknown opponent should recede rather than announce itself, and it must not
 * borrow a hue that a named player could also be given.
 */
export const AVATAR_NEUTRAL: AvatarHue = { ink: '#aeb4bc', tint: '#edeff1' }

/**
 * The figures, as path data in a 32×32 frame.
 *
 * Two rules hold across the set. Each shape reaches the edges of the frame, so
 * it crops gracefully whether `.avatar` rounds itself to a circle or to a
 * squircle — the rounding is CSS's decision, not this file's. And each covers
 * between roughly a third and three fifths of the frame, which is what keeps
 * any single mark from degenerating into a solid block or an empty wash.
 */
const RING =
  'M0 16 A16 16 0 1 0 32 16 A16 16 0 1 0 0 16 Z M8 16 A8 8 0 1 0 24 16 A8 8 0 1 0 8 16 Z'

const FIGURES: readonly string[] = [
  'M0 0 H32 V16 H0 Z', // half — the frame split on a diameter
  'M0 32 L0 6 A26 26 0 0 1 26 32 Z', // sweep — a quarter disc hung off one corner
  'M0 10 H32 V22 H0 Z', // band — a stripe through the middle
  'M0 0 H16 V16 H0 Z M16 16 H32 V32 H16 Z', // checker — two opposing quadrants
  'M0 11 A11 11 0 1 0 22 11 A11 11 0 1 0 0 11 Z', // orb — a disc pushed into a corner
  RING, // ring — a thick annulus, the hole half the width of the frame
  'M16 16 L16 0 A16 16 0 1 1 0 16 Z', // notch — a disc with a quadrant bitten out
  'M0 32 A32 32 0 0 1 32 0 A32 32 0 0 1 0 32 Z', // leaf — a vesica on the diagonal
]

/** Thinner than RING, and never given to a named player: the empty chair. */
const NEUTRAL_FIGURE =
  'M3 16 A13 13 0 1 0 29 16 A13 13 0 1 0 3 16 Z M7 16 A9 9 0 1 0 25 16 A9 9 0 1 0 7 16 Z'

/** Every title lichess hands out, plus BOT, which arrives in the same slot. */
const TITLES = new Set([
  'gm', 'wgm', 'im', 'wim', 'fm', 'wfm', 'nm', 'wnm', 'cm', 'wcm', 'lm', 'bot',
])

/**
 * The string the mark is actually derived from.
 *
 * A card may hand us "GM Magnus" from one code path and a bare "Magnus" from
 * another, depending on whether the lobby entry has been enriched yet. A title
 * is a fact about someone's rating, not about who they are, so it is stripped:
 * both spellings have to land on the same mark or an avatar changes under the
 * user mid-refresh, which is exactly the thing a stable mark is for.
 */
function identity(name: string): string {
  // `|| ''` rather than a type guard: the feed is JSON off the wire and has
  // been known to omit a name that the type says is always there.
  const parts = (name || '').trim().toLowerCase().split(/\s+/)
  if (parts.length > 1 && TITLES.has(parts[0])) parts.shift()
  return parts.join(' ')
}

/** FNV-1a, 32-bit. Small, fast, and spreads short handles well. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    // The FNV prime, 16777619, as shifts. A plain `h * 16777619` would round
    // through float64 and throw away the low bits carrying most of the entropy.
    h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) | 0
  }
  return h >>> 0
}

/**
 * One xorshift32 round between draws.
 *
 * FNV avalanches poorly across near-identical inputs — "player1" and "player2"
 * differ in a handful of low bits — so slicing hue, figure and angle straight
 * out of a single raw hash would leave them visibly correlated, and a lobby of
 * sequentially-named accounts would come out looking sorted. Stirring between
 * each draw scatters them for four instructions.
 */
function stir(h: number): number {
  h ^= h << 13
  h ^= h >>> 17
  h ^= h << 5
  return h >>> 0
}

export interface AvatarProps {
  /** The player's handle, with or without a leading title. */
  name: string
  /** Rendered edge length in px. The art itself is resolution-free. */
  size?: number
}

export function Avatar({ name, size = 28 }: AvatarProps) {
  const key = identity(name)
  const anonymous = key === '' || key === 'anonymous'

  // Three decorrelated draws: colour, figure, angle.
  const hue = fnv1a(key)
  const shape = stir(hue)
  const turn = stir(shape)

  const { ink, tint } = anonymous ? AVATAR_NEUTRAL : AVATAR_PALETTE[hue % AVATAR_PALETTE.length]
  const figure = anonymous ? NEUTRAL_FIGURE : FIGURES[shape % FIGURES.length]
  // Eighths, so diagonals are in play but nothing lands off-square by a few
  // degrees and reads as a rendering mistake. The placeholder never turns.
  const angle = anonymous ? 0 : (turn % 8) * 45

  return (
    <svg
      // Rounding lives on `.avatar` in the sheet: whether these are circles or
      // squircles is a decision for the page, and both crops are drawn for.
      className="avatar"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      // The handle is always set in text right beside the mark, so announcing
      // it here would just make a screen reader say every name twice.
      aria-hidden="true"
      focusable="false"
    >
      <rect width={32} height={32} fill={tint} />
      {/* evenodd is load-bearing: RING and the placeholder are drawn as two
          same-wound subpaths and rely on it to punch out the hole. */}
      <path d={figure} fill={ink} fillRule="evenodd" transform={`rotate(${angle} 16 16)`} />
    </svg>
  )
}
