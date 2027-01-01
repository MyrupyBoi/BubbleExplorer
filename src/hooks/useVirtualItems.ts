import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Shorter lists are drawn whole. */
const VIRTUAL_FROM = 200;
/** Rows drawn above and below the visible part. */
const OVERSCAN = 8;

export interface ItemRange {
  start: number;
  end: number;
  /** Space that stands in for the items that are not drawn. */
  before: number;
  after: number;
}

export interface ItemMetrics {
  /** Distance from one row to the next. */
  rowPitch: number;
  columns: number;
}

/** Which items to draw. `offset` is how far the list is scrolled past its first row. */
export function getVisibleRange(
  count: number,
  { rowPitch, columns }: ItemMetrics,
  offset: number,
  viewportHeight: number
): ItemRange {
  const rows = Math.ceil(count / columns);
  const visibleRows = Math.ceil(viewportHeight / rowPitch) + 1;
  // The list can be scrolled past its end for a moment after it got shorter.
  const first = Math.min(Math.floor(offset / rowPitch), rows - visibleRows) - OVERSCAN;
  const firstRow = Math.max(0, first);
  const lastRow = Math.min(rows, Math.max(0, first + visibleRows + 2 * OVERSCAN));
  return {
    start: firstRow * columns,
    end: Math.min(count, lastRow * columns),
    before: firstRow * rowPitch,
    after: (rows - lastRow) * rowPitch,
  };
}

/** The scroll position that shows a row with the least movement. */
export function getScrollToShow(
  rowTop: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  coveredTop = 0
): number {
  if (rowTop - coveredTop < scrollTop) return Math.max(0, rowTop - coveredTop);
  if (rowTop + rowHeight > scrollTop + viewportHeight) return rowTop + rowHeight - viewportHeight;
  return scrollTop;
}

export interface VirtualItemsOptions {
  count: number;
  /** Kept in view when `focusKey` changes. */
  focusIndex: number;
  focusKey: string;
  /** Height of a header that covers the top of the list. */
  getCoveredTop?: (scroller: HTMLElement) => number;
}

/**
 * Draws only the visible part of a long list. Mark each item with `data-virtual-item`, and put an
 * element with `listRef` around them whose top edge is where the first item goes, `range.before`
 * included. All rows must have the same height.
 */
export function useVirtualItems<Scroller extends HTMLElement, List extends HTMLElement>({
  count,
  focusIndex,
  focusKey,
  getCoveredTop,
}: VirtualItemsOptions) {
  const scrollRef = useRef<Scroller | null>(null);
  const listRef = useRef<List | null>(null);
  const metricsRef = useRef<ItemMetrics | null>(null);
  const isVirtual = count > VIRTUAL_FROM;
  const [range, setRange] = useState<ItemRange>({ start: 0, end: 60, before: 0, after: 0 });

  const getListTop = useCallback((): number => {
    const scroller = scrollRef.current;
    const list = listRef.current;
    if (!scroller || !list) return 0;
    return list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }, []);

  const measure = useCallback((): ItemMetrics | null => {
    const list = listRef.current;
    const items = list?.querySelectorAll<HTMLElement>('[data-virtual-item]');
    if (!list || !items?.length) return metricsRef.current;
    const first = items[0].getBoundingClientRect();
    if (first.height === 0) return metricsRef.current;
    const style = getComputedStyle(list);
    const isGrid = style.display === 'grid';
    const gap = isGrid ? parseFloat(style.rowGap) || 0 : 0;
    const columns = isGrid ? style.gridTemplateColumns.split(' ').length : 1;
    metricsRef.current = { rowPitch: items[0].offsetHeight + gap, columns };
    return metricsRef.current;
  }, []);

  const update = useCallback(() => {
    const scroller = scrollRef.current;
    const metrics = isVirtual ? measure() : null;
    if (!scroller || !metrics) return;
    const next = getVisibleRange(
      count,
      metrics,
      Math.max(0, scroller.scrollTop - getListTop()),
      scroller.clientHeight
    );
    setRange((current) =>
      current.start === next.start && current.end === next.end && current.after === next.after
        ? current
        : next
    );
  }, [count, getListTop, isVirtual, measure]);

  useLayoutEffect(() => {
    update();
    const scroller = scrollRef.current;
    if (!scroller || !isVirtual) return;
    scroller.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [isVirtual, update]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const metrics = measure();
    if (!scroller || !metrics || !focusKey) return;
    // At the very top, also show what is above the first item.
    const row = Math.floor(focusIndex / metrics.columns);
    scroller.scrollTop =
      row === 0
        ? 0
        : getScrollToShow(
            getListTop() + row * metrics.rowPitch,
            metrics.rowPitch,
            scroller.scrollTop,
            scroller.clientHeight,
            getCoveredTop?.(scroller)
          );
    update();
    // Only a new focus moves the list. A refresh must not undo scrolling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  const visible: ItemRange = isVirtual
    ? { ...range, end: Math.min(range.end, count), start: Math.min(range.start, count) }
    : { start: 0, end: count, before: 0, after: 0 };
  return { scrollRef, listRef, range: visible };
}
