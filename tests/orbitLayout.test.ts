import { describe, expect, it } from 'vitest';
import { computeOrbitSlots, wrapIndex } from '../src/utils/orbitLayout';

describe('orbitLayout', () => {
  it('wraps negative and overflowing indices safely', () => {
    expect(wrapIndex(-1, 5)).toBe(4);
    expect(wrapIndex(-6, 5)).toBe(4);
    expect(wrapIndex(5, 5)).toBe(0);
    expect(wrapIndex(7, 5)).toBe(2);
    expect(wrapIndex(3, 0)).toBe(0);
  });

  it('returns empty array when there are no items', () => {
    expect(computeOrbitSlots(0, 0, 10, 250, 180)).toEqual([]);
  });

  it('places focused item strictly at 12 o clock', () => {
    const slots = computeOrbitSlots(4, 2, 10, 200, 150);
    const focused = slots.find((s) => s.isFocused);
    expect(focused).toBeDefined();
    expect(focused?.itemIndex).toBe(2);
    expect(focused?.angleRad).toBeCloseTo(-Math.PI / 2, 5);
    expect(focused?.x).toBeCloseTo(0, 5);
    expect(focused?.y).toBeCloseTo(-150, 5);
    expect(focused?.opacity).toBe(1);
    expect(focused?.zIndex).toBe(50);
  });

  it('displays all items when count <= maxVisible', () => {
    const slots = computeOrbitSlots(6, 0, 10, 240, 180);
    expect(slots).toHaveLength(6);
    const uniqueIndices = new Set(slots.map((s) => s.itemIndex));
    expect(uniqueIndices.size).toBe(6);
  });

  it('windows items circularly when count > maxVisible', () => {
    const slots = computeOrbitSlots(50, 0, 10, 260, 190);
    expect(slots).toHaveLength(10);
    const indices = slots.map((s) => s.itemIndex);
    // Wraps around the end (46..49) and continues at start (0..5)
    expect(indices).toContain(49);
    expect(indices).toContain(0);
    expect(indices).toContain(1);
  });
});
