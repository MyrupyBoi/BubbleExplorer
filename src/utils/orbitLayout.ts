export type BubblePurpleTint = 'none' | 'soft' | 'deep';

export interface OrbitSlot {
  /** Index into the filtered items array. */
  itemIndex: number;
  /** Signed circular distance from the focused index (0 = focused at 6 o'clock). */
  offset: number;
  /** Angle in radians (Math.PI / 2 is straight down / 6 o'clock). */
  angleRad: number;
  /** Horizontal pixel offset from center of orbit. */
  x: number;
  /** Vertical pixel offset from center of orbit. */
  y: number;
  /** Scale multiplier for visual depth hierarchy. */
  scale: number;
  /** Opacity multiplier (reaches exactly 0 once a bubble is above the parent directory bubble). */
  opacity: number;
  /** CSS z-index so upper bubbles sit behind the fade veil and focused bubble stays on top. */
  zIndex: number;
  /** True for the single active bubble at 6 o'clock (under the parent directory). */
  isFocused: boolean;
}

/** Safe positive modulo wrapping any integer into [0, length - 1]. */
export function wrapIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return ((index % length) + length) % length;
}

/**
 * Deterministically assigns a subtle purple tint variant to each bubble key
 * (~60% mainly black, ~20% soft purple fade, ~20% deeper purple fade).
 */
export function getBubblePurpleTint(key: string): BubblePurpleTint {
  let h = 2166136261;
  const normalized = key.toLowerCase();
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const bucket = (h >>> 0) % 5;
  if (bucket === 3) return 'soft';
  if (bucket === 4) return 'deep';
  return 'none';
}

/** Largest gap between neighbours, so folders with few items keep them beside the parent, not above it. */
const MAX_STEP_ANGLE = Math.PI / 3;

/**
 * Opacity of a non-focused bubble at vertical offset `y`: brightest at the bottom
 * of the ring, fully transparent from the parent bubble's top edge upward.
 */
export function getOrbitOpacity(y: number, radiusY: number, parentRadius: number): number {
  const t = (y + parentRadius) / (radiusY + parentRadius);
  if (t <= 0) return 0;
  return 0.95 * Math.pow(Math.min(1, t), 0.7);
}

/**
 * Computes orbital ring coordinates for the current window of visible bubbles.
 *
 * - Focused item (`offset === 0`) is always anchored directly under the parent
 *   directory at 6 o'clock (`Math.PI / 2`).
 * - Next (`offset > 0`) flows right/counter-clockwise from the bottom; previous
 *   (`offset < 0`) flows left/clockwise from the bottom.
 * - Bubbles in the upper hemisphere (`y < 0`) sit behind the top fade veil
 *   (`zIndex < 28`) and are fully transparent once their center passes the top
 *   edge of the parent bubble (`y <= -parentRadius`).
 */
export function computeOrbitSlots(
  totalItems: number,
  selectedIndex: number,
  maxVisible: number,
  radiusX: number,
  radiusY: number,
  parentRadius: number
): OrbitSlot[] {
  if (totalItems <= 0) return [];

  const safeMax = Math.max(2, Math.floor(maxVisible));
  const safeSelected = wrapIndex(selectedIndex, totalItems);
  const isVirtualized = totalItems > safeMax;
  const visibleCount = isVirtualized ? safeMax : totalItems;

  const halfBefore = Math.floor((visibleCount - 1) / 2);
  const halfAfter = visibleCount - 1 - halfBefore;
  const stepAngle = Math.min(MAX_STEP_ANGLE, (Math.PI * 2) / visibleCount);
  const baseAngle = Math.PI / 2;

  const slots: OrbitSlot[] = [];

  for (let offset = -halfBefore; offset <= halfAfter; offset++) {
    const itemIndex = wrapIndex(safeSelected + offset, totalItems);
    const angleRad = baseAngle - offset * stepAngle;
    const x = Math.cos(angleRad) * radiusX;
    const y = Math.sin(angleRad) * radiusY;

    const absOffset = Math.abs(offset);
    const maxOffset = Math.max(halfBefore, halfAfter, 1);
    const distRatio = absOffset / maxOffset;

    // +1 at 6 o'clock (focused under parent), 0 at midline, -1 at 12 o'clock (above parent)
    const verticalNorm = Math.sin(angleRad);
    const progress = (verticalNorm + 1) / 2;

    const isFocused = offset === 0;
    const scale = isFocused ? 1.16 : Math.max(0.74, 1 - distRatio * 0.24);

    const opacity = isFocused ? 1 : getOrbitOpacity(y, radiusY, parentRadius);

    let zIndex: number;
    if (isFocused) {
      zIndex = 50;
    } else if (y < 0) {
      zIndex = Math.max(10, Math.min(24, Math.round(12 + progress * 24)));
    } else {
      zIndex = Math.min(46, Math.max(30, Math.round(30 + (progress - 0.5) * 32)));
    }

    slots.push({
      itemIndex,
      offset,
      angleRad,
      x,
      y,
      scale,
      opacity,
      zIndex,
      isFocused,
    });
  }

  return slots;
}
