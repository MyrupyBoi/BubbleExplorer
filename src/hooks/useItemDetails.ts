import { useEffect, useRef, useState } from 'react';
import type { DetailsColumn, FsItem } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';

type Values = Partial<Record<DetailsColumn, string>>;

const MAX_CACHED = 5000;
const keyOf = (item: FsItem): string => `${item.path}|${item.modifiedMs ?? 0}`;

/** Reads extra columns, such as the length of a video, for the files that are on screen. */
export function useItemDetails(
  items: FsItem[],
  columns: DetailsColumn[]
): (item: FsItem) => Values | undefined {
  const cache = useRef(new Map<string, Values>());
  const [, setVersion] = useState(0);
  const columnKey = columns.join();

  useEffect(() => cache.current.clear(), [columnKey]);

  useEffect(() => {
    if (!columnKey) return;
    let isCurrent = true;
    // Waits until scrolling pauses.
    const timer = window.setTimeout(() => {
      const missing = items.filter((item) => item.kind === 'file' && !cache.current.has(keyOf(item)));
      if (missing.length === 0) return;
      const paths = missing.map((item) => item.path);
      void bubbleApi
        .getItemDetails(paths, columnKey.split(',') as DetailsColumn[])
        .catch(() => [])
        .then((rows) => {
          if (!isCurrent) return;
          if (cache.current.size > MAX_CACHED) cache.current.clear();
          missing.forEach((item, index) => cache.current.set(keyOf(item), rows[index] ?? {}));
          setVersion((version) => version + 1);
        });
    }, 80);
    return () => {
      isCurrent = false;
      window.clearTimeout(timer);
    };
  }, [items, columnKey]);

  return (item) => cache.current.get(keyOf(item));
}
