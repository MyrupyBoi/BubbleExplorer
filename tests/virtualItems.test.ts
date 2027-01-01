import { describe, expect, it } from 'vitest';
import { getScrollToShow, getVisibleRange } from '../src/hooks/useVirtualItems';

describe('getVisibleRange', () => {
  const details = { rowPitch: 30, columns: 1 };

  it('draws a small part of a long list and reserves space for the rest', () => {
    const range = getVisibleRange(10_000, details, 150_000, 600);
    expect(range.start).toBe(4992);
    expect(range.end).toBeLessThan(5040);
    expect(range.before + (range.end - range.start) * 30 + range.after).toBe(300_000);
  });

  it('reaches both ends', () => {
    expect(getVisibleRange(10_000, details, 0, 600)).toMatchObject({ start: 0, before: 0 });
    expect(getVisibleRange(10_000, details, 299_400, 600)).toMatchObject({ end: 10_000, after: 0 });
  });

  it('starts at a full row of a grid and keeps an incomplete last row', () => {
    const grid = { rowPitch: 150, columns: 7 };
    const middle = getVisibleRange(1000, grid, 9000, 600);
    expect(middle.start % 7).toBe(0);
    expect(getVisibleRange(1000, grid, 1e6, 600)).toMatchObject({ end: 1000, after: 0 });
  });

  it('still shows items when the list got shorter than the scroll position', () => {
    const range = getVisibleRange(210, details, 250_000, 600);
    expect(range.end).toBe(210);
    expect(range.start).toBeLessThan(190);
  });
});

describe('getScrollToShow', () => {
  it('moves only as far as needed', () => {
    expect(getScrollToShow(500, 30, 400, 600)).toBe(400);
    expect(getScrollToShow(300, 30, 400, 600)).toBe(300);
    expect(getScrollToShow(300, 30, 400, 600, 36)).toBe(264);
    expect(getScrollToShow(1000, 30, 400, 600)).toBe(430);
  });
});
