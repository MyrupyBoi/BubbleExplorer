import path from 'node:path';
import type { DetailsColumn } from '../shared/types';
import { isOnlineOnly } from './directoryReader';
import { callHelper, hasHelper } from './nativeHelper';

/** The names Windows uses for the extra columns. Dates come with the listing. */
const PROPERTIES: Partial<Record<DetailsColumn, string>> = {
  dimensions: 'System.Image.Dimensions',
  length: 'System.Media.Duration',
  dateTaken: 'System.Photo.DateTaken',
  title: 'System.Title',
  authors: 'System.Author',
  artists: 'System.Music.Artist',
  album: 'System.Music.AlbumTitle',
  tags: 'System.Keywords',
};
const MAX_PATHS = 200;

/** Extra columns for the details view, as Windows would show them. Empty where there is no value. */
export async function getItemDetails(
  paths: string[],
  columns: DetailsColumn[]
): Promise<Array<Partial<Record<DetailsColumn, string>>>> {
  const wanted = columns.filter((column) => Object.hasOwn(PROPERTIES, column));
  if (!hasHelper() || wanted.length === 0) return paths.map(() => ({}));
  const local = await Promise.all(
    // Windows would download files that are only online to read them.
    paths.slice(0, MAX_PATHS).map(async (p) => (path.isAbsolute(p) && !(await isOnlineOnly(p)) ? p : ''))
  );
  const names = wanted.map((column) => PROPERTIES[column]!);
  const readable = local.filter(Boolean);
  const rows = await callHelper<Array<Record<string, string> | null>>(
    'details',
    { paths: readable, names },
    { timeoutMs: 30_000 }
  );
  const byPath = new Map(readable.map((p, index) => [p, rows[index]]));
  return paths.map((p) => {
    const row = byPath.get(p);
    return Object.fromEntries(
      wanted.flatMap((column, index) => (row?.[names[index]] ? [[column, row[names[index]]]] : []))
    );
  });
}
