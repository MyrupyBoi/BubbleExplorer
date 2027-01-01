export interface OrbitSlot {
  /** Index into the filtered items array. */
  itemIndex: number;
  /** Signed circular distance from the focused index (0 = focused at 12 o'clock). */
  offset: number;
  /** Angle in radians (-Math.PI / 2 is straight up / 12 o'clock). */
  angleRad: number;
  /** Horizontal pixel offset from center of orbit. */
  x: number;
  /** Vertical pixel offset from center of orbit. */
  y: number;
  /** Scale multiplier for visual depth hierarchy. */
  scale: number;
  /** Opacity multiplier (edge slots fade gently when virtualized). */
  opacity: number;
  /** CSS z-index so focused bubble stays cleanly on top. */
  zIndex: number;
  /** True for the single active bubble at 12 o'clock. */
  isFocused: boolean;
}

/** Safe positive modulo wrapping any integer into [0, length - 1]. */
export function wrapIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return ((index % length) + length) % length;
}

/**
 * Computes orbital ring coordinates for the current window of visible bubbles.
 *
 * - Focused item (`offset === 0`) is always anchored at 12 o'clock (`-Math.PI / 2`).
 * - When `totalItems <= maxVisible`, every item is placed evenly around the full 2π ring.
 * - When `totalItems > maxVisible`, a circular window of `maxVisible` items surrounds the
 *   selected index, tapering in scale and opacity near the bottom (6 o'clock) edge.
 */
export function computeOrbitSlots(
  totalItems: number,
  selectedIndex: number,
  maxVisible: number,
  radiusX: number,
  radiusY: number
): OrbitSlot[] {
  if (totalItems <= 0) return [];

  const safeMax = Math.max(2, Math.floor(maxVisible));
  const safeSelected = wrapIndex(selectedIndex, totalItems);
  const isVirtualized = totalItems > safeMax;
  const visibleCount = isVirtualized ? safeMax : totalItems;

  const halfBefore = Math.floor((visibleCount - 1) / 2);
  const halfAfter = visibleCount - 1 - halfBefore;
  const stepAngle = (Math.PI * 2) / visibleCount;
  const baseAngle = -Math.PI / 2;

  const slots: OrbitSlot[] = [];

  for (let offset = -halfBefore; offset <= halfAfter; offset++) {
    const itemIndex = wrapIndex(safeSelected + offset, totalItems);
    const angleRad = baseAngle + offset * stepAngle;
    const x = Math.cos(angleRad) * radiusX;
    const y = Math.sin(angleRad) * radiusY;

    const absOffset = Math.abs(offset);
    const maxOffset = Math.max(halfBefore, halfAfter, 1);
    const distRatio = absOffset / maxOffset;

    const isFocused = offset === 0;
    const scale = isFocused ? 1.16 : Math.max(0.74, 1 - distRatio * 0.24);

    let opacity = 1;
    if (!isFocused) {
      if (isVirtualized && absOffset === maxOffset) {
        opacity = 0.42;
      } else if (isVirtualized && absOffset === maxOffset - 1) {
        opacity = 0.68;
      } else {
        opacity = Math.max(0.58, 0.94 - distRatio * 0.28);
      }
    }

    const zIndex = isFocused ? 50 : Math.max(10, 40 - absOffset * 4);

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
