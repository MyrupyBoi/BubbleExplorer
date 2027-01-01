import { describe, expect, it } from 'vitest';
import {
  advanceRingPosition,
  computeOrbitSlots,
  getBubblePurpleTint,
  resolveRingTarget,
  wrapIndex,
} from '../src/utils/orbitLayout';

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

  it('repeats small folders around a full ring so both sides are populated', () => {
    for (const total of [2, 3, 6]) {
      const slots = computeOrbitSlots(total, 0, 10, 240, 180, 79);
      expect(slots).toHaveLength(10);
      expect(new Set(slots.map((s) => s.itemIndex)).size).toBe(total);
      for (const offset of [-2, -1, 1, 2]) {
        const slot = slots.find((s) => s.offset === offset);
        expect(slot?.itemIndex).toBe(wrapIndex(offset, total));
        expect(slot?.opacity).toBeGreaterThan(0.4);
      }
    }
  });

  it('shows a lone item once, resting at 6 o clock', () => {
    const slots = computeOrbitSlots(1, 0, 10, 240, 180, 79);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ itemIndex: 0, offset: 0, isFocused: true, isRepeat: false });
    expect(resolveRingTarget(0, 1, 0, 1)).toBe(0);
  });

  it('marks exactly one slot per item as the original, including the focused one', () => {
    for (const total of [1, 2, 3, 9, 10, 40]) {
      for (const position of [0, 0.4, 0.6, 7]) {
        const slots = computeOrbitSlots(total, position, 10, 240, 180, 79);
        const originals = slots.filter((s) => !s.isRepeat).map((s) => s.itemIndex);
        expect(new Set(originals).size).toBe(Math.min(total, 10));
        expect(originals).toHaveLength(Math.min(total, 10));
        expect(slots.find((s) => s.isFocused)?.isRepeat).toBe(false);
      }
    }
  });

  it('moves every bubble a small distance along the ring as the position advances', () => {
    let prev = computeOrbitSlots(2, 0, 10, 240, 180, 79);
    for (let position = 0.05; position <= 3; position += 0.05) {
      const next = computeOrbitSlots(2, position, 10, 240, 180, 79);
      for (const slot of next) {
        expect((slot.x / 240) ** 2 + (slot.y / 180) ** 2).toBeCloseTo(1, 6);
        const before = prev.find((s) => s.virtualIndex === slot.virtualIndex);
        if (!before) {
          expect(slot.opacity).toBe(0); // only ever joins the ring while invisible
          continue;
        }
        expect(Math.hypot(slot.x - before.x, slot.y - before.y)).toBeLessThan(10);
      }
      for (const gone of prev.filter((p) => !next.some((n) => n.virtualIndex === p.virtualIndex))) {
        expect(gone.opacity).toBe(0);
      }
      prev = next;
    }
  });

  it('rolls in the scroll direction even when next and previous are the same item', () => {
    expect(resolveRingTarget(0, 1, 1, 2)).toBe(1);
    expect(resolveRingTarget(0, -1, 1, 2)).toBe(-1);
    expect(resolveRingTarget(-3, 0, 1, 2)).toBe(-3);
  });

  it('takes the shortest way round when the index changes without scrolling', () => {
    expect(resolveRingTarget(0, 0, 9, 10)).toBe(-1);
    expect(resolveRingTarget(19, 0, 1, 10)).toBe(21);
    expect(resolveRingTarget(4, 0, 0, 0)).toBe(0);
  });

  it('eases the ring position to its target without overshooting', () => {
    let position = 0;
    for (let i = 0; i < 60 && position !== 1; i++) {
      const next = advanceRingPosition(position, 1, 16, 95);
      expect(next).toBeGreaterThan(position);
      expect(next).toBeLessThanOrEqual(1);
      position = next;
    }
    expect(position).toBe(1);
    expect(advanceRingPosition(0, 1, 16, 0)).toBe(1);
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
