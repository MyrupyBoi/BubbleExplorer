export type BubblePurpleTint = 'none' | 'soft' | 'deep';

export interface OrbitSlot {
  /** Unbounded position on the endless ring; stable while the bubble travels along the orbit. */
  virtualIndex: number;
  /** Index into the filtered items array. */
  itemIndex: number;
  /** Signed, possibly fractional, distance in slots from 6 o'clock. */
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
  /** True for the single bubble nearest 6 o'clock (under the parent directory). */
  isFocused: boolean;
  /** True when a closer slot already shows the same item (small folders repeat around the ring). */
  isRepeat: boolean;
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

/**
 * Picks the ring slot that should rest at 6 o'clock for `selectedIndex`, staying
 * as close as possible to the current `target`.
 *
 * `steps` is the signed scroll distance since the last call. It decides the
 * direction when the index alone cannot: with two items, next and previous both
 * select the other one.
 */
export function resolveRingTarget(
  target: number,
  steps: number,
  selectedIndex: number,
  totalItems: number
): number {
  if (totalItems <= 0) return 0;
  if (totalItems === 1) return target; // nothing to scroll to
  const wanted = wrapIndex(selectedIndex, totalItems);
  const stepped = target + steps;
  if (wrapIndex(stepped, totalItems) === wanted) return stepped;
  const forward = wrapIndex(wanted - target, totalItems);
  return target + (forward <= totalItems / 2 ? forward : forward - totalItems);
}

/** Frame-rate independent ease-out of the ring position toward its target slot. */
export function advanceRingPosition(
  position: number,
  target: number,
  elapsedMs: number,
  easeMs: number
): number {
  if (easeMs <= 0) return target;
  const next = target + (position - target) * Math.exp(-Math.max(0, elapsedMs) / easeMs);
  return Math.abs(target - next) < 0.002 ? target : next;
}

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
 * Computes orbital ring coordinates for every bubble around the parent directory.
 *
 * - The ring is endless and always holds `ringSize` evenly spaced bubbles; folders
 *   with fewer items repeat them around it. A lone item is shown once, so that it
 *   does not read as several matches.
 * - `position` is the slot index at 6 o'clock (`Math.PI / 2`), directly under the
 *   parent. It is fractional while the ring is rolling.
 * - Next (`offset > 0`) sits to the right and previous (`offset < 0`) to the left.
 *   Bubbles join and leave the ring at 12 o'clock, where they are invisible.
 * - Bubbles in the upper hemisphere (`y < 0`) sit behind the top fade veil
 *   (`zIndex < 28`) and are fully transparent once their center passes the top
 *   edge of the parent bubble (`y <= -parentRadius`).
 */
export function computeOrbitSlots(
  totalItems: number,
  position: number,
  ringSize: number,
  radiusX: number,
  radiusY: number,
  parentRadius: number
): OrbitSlot[] {
  if (totalItems <= 0) return [];

  const slotCount = Math.max(6, Math.floor(ringSize));
  const halfRing = slotCount / 2;
  const stepAngle = (Math.PI * 2) / slotCount;
  const firstIndex = Math.floor(position - halfRing) + 1;
  const focusedIndex = Math.round(position);

  const slots: OrbitSlot[] = [];

  for (let virtualIndex = firstIndex; virtualIndex < firstIndex + slotCount; virtualIndex++) {
    if (totalItems === 1 && virtualIndex !== focusedIndex) continue;
    const offset = virtualIndex - position;
    const absOffset = Math.abs(offset);
    const angleRad = Math.PI / 2 - offset * stepAngle;
    const x = Math.cos(angleRad) * radiusX;
    const y = Math.sin(angleRad) * radiusY;

    // +1 at 6 o'clock (focused under parent), 0 at midline, -1 at 12 o'clock (above parent)
    const progress = (Math.sin(angleRad) + 1) / 2;

    const isFocused = virtualIndex === focusedIndex;
    // Shrinks gently with distance, and swells to 1.16 over the last slot before 6 o'clock.
    const scale =
      Math.max(0.74, 1 - (absOffset / halfRing) * 0.24) + Math.max(0, 1 - absOffset) * 0.16;

    const opacity = isFocused ? 1 : getOrbitOpacity(y, radiusY, parentRadius);

    let zIndex: number;
    if (isFocused) {
      zIndex = 50;
    } else if (y < 0) {
      zIndex = Math.max(10, Math.min(24, Math.round(12 + progress * 24)));
    } else {
      zIndex = Math.min(46, Math.max(30, Math.round(30 + (progress - 0.5) * 32)));
    }

    // Each item's slot nearest the focused one is the original (ties go to the right-hand side).
    const fromFocus = virtualIndex - focusedIndex;
    const isRepeat =
      Math.abs(fromFocus) > totalItems / 2 || (fromFocus < 0 && -fromFocus === totalItems / 2);

    slots.push({
      virtualIndex,
      itemIndex: wrapIndex(virtualIndex, totalItems),
      offset,
      angleRad,
      x,
      y,
      scale,
      opacity,
      zIndex,
      isFocused,
      isRepeat: isRepeat && slotCount > totalItems,
    });
  }

  return slots;
}
