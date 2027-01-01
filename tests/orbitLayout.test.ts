import { describe, expect, it } from 'vitest';
import { computeOrbitSlots, getBubblePurpleTint, wrapIndex } from '../src/utils/orbitLayout';

describe('orbitLayout', () => {
  it('wraps negative and overflowing indices safely', () => {
    expect(wrapIndex(-1, 5)).toBe(4);
    expect(wrapIndex(-6, 5)).toBe(4);
    expect(wrapIndex(5, 5)).toBe(0);
    expect(wrapIndex(7, 5)).toBe(2);
    expect(wrapIndex(3, 0)).toBe(0);
  });

  it('returns empty array when there are no items', () => {
    expect(computeOrbitSlots(0, 0, 10, 250, 180, 79)).toEqual([]);
  });

  it('places focused item strictly at 6 o clock under the parent directory', () => {
    const slots = computeOrbitSlots(4, 2, 10, 200, 150, 79);
    const focused = slots.find((s) => s.isFocused);
    expect(focused).toBeDefined();
    expect(focused?.itemIndex).toBe(2);
    expect(focused?.angleRad).toBeCloseTo(Math.PI / 2, 5);
    expect(focused?.x).toBeCloseTo(0, 5);
    expect(focused?.y).toBeCloseTo(150, 5);
    expect(focused?.opacity).toBe(1);
    expect(focused?.zIndex).toBe(50);
  });

  it('displays all items when count <= maxVisible', () => {
    const slots = computeOrbitSlots(6, 0, 10, 240, 180, 79);
    expect(slots).toHaveLength(6);
    const uniqueIndices = new Set(slots.map((s) => s.itemIndex));
    expect(uniqueIndices.size).toBe(6);
  });

  it('windows items circularly when count > maxVisible', () => {
    const slots = computeOrbitSlots(50, 0, 10, 260, 190, 79);
    expect(slots).toHaveLength(10);
    const indices = slots.map((s) => s.itemIndex);
    // Wraps around the end (46..49) and continues at start (0..5)
    expect(indices).toContain(49);
    expect(indices).toContain(0);
    expect(indices).toContain(1);
  });

  it('fades upper-hemisphere slots and layers them behind the top veil', () => {
    const slots = computeOrbitSlots(8, 0, 10, 240, 180, 79);
    const upper = slots.filter((s) => s.y < -10);
    const lowerNonFocused = slots.filter((s) => s.y >= 0 && !s.isFocused);

    expect(upper.length).toBeGreaterThan(0);
    expect(lowerNonFocused.length).toBeGreaterThan(0);

    const maxUpperOpacity = Math.max(...upper.map((s) => s.opacity));
    const minLowerOpacity = Math.min(...lowerNonFocused.map((s) => s.opacity));
    expect(maxUpperOpacity).toBeLessThan(minLowerOpacity);

    for (const slot of upper) {
      expect(slot.zIndex).toBeLessThan(28);
    }
    for (const slot of lowerNonFocused) {
      expect(slot.zIndex).toBeGreaterThanOrEqual(30);
    }
  });

  it('fully hides every bubble above the parent directory bubble', () => {
    for (const total of [4, 5, 8, 10, 30]) {
      const slots = computeOrbitSlots(total, 0, 10, 260, 190, 79);
      const above = slots.filter((s) => s.y <= -79);
      expect(above.length).toBeGreaterThan(0);
      for (const slot of above) expect(slot.opacity).toBe(0);
      for (const slot of slots.filter((s) => s.y > -79)) expect(slot.opacity).toBeGreaterThan(0);
    }
  });

  it('keeps every item in view when a folder has only two or three', () => {
    for (const total of [2, 3]) {
      for (let selected = 0; selected < total; selected++) {
        const slots = computeOrbitSlots(total, selected, 10, 260, 190, 79);
        expect(slots).toHaveLength(total);
        for (const slot of slots) expect(slot.opacity).toBeGreaterThan(0.5);
      }
    }
  });

  it('assigns deterministic purple tints with both black and purple variants', () => {
    const samplePaths = [
      'C:\\Users\\Demo\\Documents',
      'C:\\Users\\Demo\\Downloads',
      'C:\\Users\\Demo\\Projects',
      'C:\\Users\\Demo\\Pictures',
      'C:\\Users\\Demo\\Videos',
      'C:\\Users\\Demo\\Music',
      'C:\\Users\\Demo\\Desktop',
      'C:\\Users\\Demo\\AppData',
      'C:\\Windows\\System32',
      'D:\\Games',
    ];

    const tints = samplePaths.map((p) => getBubblePurpleTint(p));
    // Deterministic across repeated calls and case-insensitive
    expect(tints).toEqual(samplePaths.map((p) => getBubblePurpleTint(p.toUpperCase())));
    expect(tints.some((t) => t === 'none')).toBe(true);
    expect(tints.some((t) => t === 'soft' || t === 'deep')).toBe(true);
  });
});
