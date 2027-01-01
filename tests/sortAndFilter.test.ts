import { describe, expect, it } from 'vitest';
import { THIS_PC_PATH, type FsItem } from '../shared/types';
import {
  BUBBLE_DRAG_MIME,
  canDropPathsOnTarget,
  filterFsItems,
  formatBytes,
  formatDateShort,
  getDragPaths,
  getItemTypeLabel,
  isImageExtension,
  isPathSelfOrDescendant,
  parseDragPathsPayload,
  sortFsItems,
  sumSelectedBytes,
} from '../src/utils/sortAndFilter';

const makeFile = (
  name: string,
  overrides: Partial<FsItem> = {}
): FsItem => ({
  name,
  path: `/root/${name}`,
  kind: 'file',
  extension: name.includes('.') ? name.split('.').pop() : undefined,
  ...overrides,
});

const makeFolder = (name: string, overrides: Partial<FsItem> = {}): FsItem => ({
  name,
  path: `/root/${name}`,
  kind: 'folder',
  ...overrides,
});

const makeDrive = (
  letter: string,
  totalBytes?: number,
  freeBytes?: number,
  overrides: Partial<FsItem> = {}
): FsItem => ({
  name: `Local Disk (${letter})`,
  path: `${letter}\\`,
  kind: 'drive',
  driveMeta: {
    letter,
    label: 'Local Disk',
    driveType: 'Local Disk',
    totalBytes,
    freeBytes,
  },
  ...overrides,
});

describe('formatBytes', () => {
  it('handles missing, invalid, and scaled values', () => {
    expect(formatBytes(undefined)).toBe('');
    expect(formatBytes(NaN)).toBe('');
    expect(formatBytes(-5)).toBe('');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(150 * 1024)).toBe('150 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
    expect(formatBytes(3.5 * 1024 ** 3)).toBe('3.5 GB');
    expect(formatBytes(1.2 * 1024 ** 4)).toBe('1.2 TB');
  });
});

describe('formatDateShort', () => {
  it('returns empty string for missing or non-finite timestamps and formats valid dates', () => {
    expect(formatDateShort(undefined)).toBe('');
    expect(formatDateShort(NaN)).toBe('');
    const formatted = formatDateShort(Date.UTC(2027, 0, 15, 12, 30));
    expect(formatted).toContain('2027');
    expect(formatted.length).toBeGreaterThan(6);
  });
});

describe('getItemTypeLabel & isImageExtension', () => {
  it('returns Windows Explorer-style labels for drives, folders, known and unknown extensions', () => {
    expect(getItemTypeLabel(makeDrive('C:'))).toBe('Local Disk');
    expect(getItemTypeLabel(makeFolder('src'))).toBe('File folder');
    expect(getItemTypeLabel(makeFile('index.ts'))).toBe('TypeScript File');
    expect(getItemTypeLabel(makeFile('logo.PNG'))).toBe('PNG Image');
    expect(getItemTypeLabel(makeFile('backup.zip'))).toBe('ZIP Archive');
    expect(getItemTypeLabel(makeFile('notes.xyz'))).toBe('XYZ File');
    expect(getItemTypeLabel(makeFile('LICENSE'))).toBe('File');
  });

  it('recognizes previewable image extensions case-insensitively', () => {
    expect(isImageExtension('png')).toBe(true);
    expect(isImageExtension('.JPEG')).toBe(true);
    expect(isImageExtension('webp')).toBe(true);
    expect(isImageExtension('svg')).toBe(true);
    expect(isImageExtension('ico')).toBe(true);
    expect(isImageExtension('bmp')).toBe(true);
    expect(isImageExtension('pdf')).toBe(false);
    expect(isImageExtension(undefined)).toBe(false);
  });
});

describe('sortFsItems', () => {
  it('never mutates input and always keeps drives -> folders -> files in both directions', () => {
    const items: FsItem[] = [
      makeFile('z.txt'),
      makeFolder('beta'),
      makeDrive('D:', 500, 100),
      makeFile('a.txt'),
      makeFolder('alpha'),
      makeDrive('C:', 1000, 200),
    ];
    const snapshot = items.map((i) => i.name);

    const asc = sortFsItems(items, 'name', 'asc');
    expect(items.map((i) => i.name)).toEqual(snapshot);
    expect(asc.map((i) => i.kind)).toEqual(['drive', 'drive', 'folder', 'folder', 'file', 'file']);
    expect(asc.map((i) => i.path)).toEqual([
      'C:\\',
      'D:\\',
      '/root/alpha',
      '/root/beta',
      '/root/a.txt',
      '/root/z.txt',
    ]);

    const desc = sortFsItems(items, 'name', 'desc');
    expect(desc.map((i) => i.kind)).toEqual(['drive', 'drive', 'folder', 'folder', 'file', 'file']);
    expect(desc.map((i) => i.path)).toEqual([
      'D:\\',
      'C:\\',
      '/root/beta',
      '/root/alpha',
      '/root/z.txt',
      '/root/a.txt',
    ]);
  });

  it('uses natural numeric case-insensitive collation (file2 before file10)', () => {
    const items = [
      makeFile('file10.txt'),
      makeFile('File2.txt'),
      makeFile('file1.txt'),
      makeFile('file20.txt'),
    ];
    expect(sortFsItems(items, 'name', 'asc').map((i) => i.name)).toEqual([
      'file1.txt',
      'File2.txt',
      'file10.txt',
      'file20.txt',
    ]);
    expect(sortFsItems(items, 'name', 'desc').map((i) => i.name)).toEqual([
      'file20.txt',
      'file10.txt',
      'File2.txt',
      'file1.txt',
    ]);
  });

  it('sorts modified timestamps with missing values always last', () => {
    const items = [
      makeFile('missing.txt'),
      makeFile('older.txt', { modifiedMs: 1000 }),
      makeFile('newer.txt', { modifiedMs: 5000 }),
      makeFile('mid.txt', { modifiedMs: 3000 }),
    ];

    expect(sortFsItems(items, 'modified', 'asc').map((i) => i.name)).toEqual([
      'older.txt',
      'mid.txt',
      'newer.txt',
      'missing.txt',
    ]);
    expect(sortFsItems(items, 'modified', 'desc').map((i) => i.name)).toEqual([
      'newer.txt',
      'mid.txt',
      'older.txt',
      'missing.txt',
    ]);
  });

  it('sorts size for files and drives by totalBytes while folders fall back to name', () => {
    const items: FsItem[] = [
      makeDrive('C:', 1000),
      makeDrive('D:', 2000),
      makeFolder('zeta'),
      makeFolder('alpha'),
      makeFile('big.bin', { sizeBytes: 900 }),
      makeFile('unknown.bin'),
      makeFile('small.bin', { sizeBytes: 10 }),
    ];

    expect(sortFsItems(items, 'size', 'asc').map((i) => i.name)).toEqual([
      'Local Disk (C:)',
      'Local Disk (D:)',
      'alpha',
      'zeta',
      'small.bin',
      'big.bin',
      'unknown.bin',
    ]);
    expect(sortFsItems(items, 'size', 'desc').map((i) => i.name)).toEqual([
      'Local Disk (D:)',
      'Local Disk (C:)',
      'zeta',
      'alpha',
      'big.bin',
      'small.bin',
      'unknown.bin',
    ]);
  });

  it('sorts by type label with natural name tie-break', () => {
    const items = [
      makeFile('b.zip'),
      makeFile('a.png'),
      makeFile('c.ts'),
      makeFile('b.ts'),
      makeFile('a.zip'),
    ];

    expect(sortFsItems(items, 'type', 'asc').map((i) => i.name)).toEqual([
      'a.png',
      'b.ts',
      'c.ts',
      'a.zip',
      'b.zip',
    ]);
    expect(sortFsItems(items, 'type', 'desc').map((i) => i.name)).toEqual([
      'a.zip',
      'b.zip',
      'b.ts',
      'c.ts',
      'a.png',
    ]);
  });
});

describe('filterFsItems', () => {
  const items = [
    makeFile('app.ts'),
    makeFile('app.tsx'),
    makeFile('app.ts.bak'),
    makeFile('Report_01.txt'),
    makeFile('Report_100.txt'),
    makeFile('README.md'),
  ];

  it('returns original array reference for empty/whitespace query', () => {
    expect(filterFsItems(items, '   ')).toBe(items);
  });

  it('matches case-insensitive substrings when no wildcard is present', () => {
    expect(filterFsItems(items, 'readme').map((i) => i.name)).toEqual(['README.md']);
    expect(filterFsItems(items, 'APP').map((i) => i.name)).toEqual([
      'app.ts',
      'app.tsx',
      'app.ts.bak',
    ]);
  });

  it('supports anchored * and ? wildcard patterns case-insensitively', () => {
    expect(filterFsItems(items, '*.ts').map((i) => i.name)).toEqual(['app.ts']);
    expect(filterFsItems(items, 'report_??.txt').map((i) => i.name)).toEqual(['Report_01.txt']);
    expect(filterFsItems(items, 'app.*').map((i) => i.name)).toEqual([
      'app.ts',
      'app.tsx',
      'app.ts.bak',
    ]);
  });
});

describe('sumSelectedBytes', () => {
  it('sums finite positive file sizes for selected paths only', () => {
    const items: FsItem[] = [
      makeDrive('C:', 10000),
      makeFolder('src', { sizeBytes: 999 }),
      makeFile('a.ts', { sizeBytes: 120 }),
      makeFile('b.ts', { sizeBytes: 380 }),
      makeFile('c.ts', { sizeBytes: 500 }),
      makeFile('d.ts'),
    ];
    const selected = new Set([
      'C:\\',
      '/root/src',
      '/root/a.ts',
      '/root/b.ts',
      '/root/d.ts',
    ]);
    expect(sumSelectedBytes(items, selected)).toBe(500);
    expect(sumSelectedBytes(items, new Set())).toBe(0);
  });
});

describe('drag-and-drop helpers', () => {
  it('exposes the shared MIME constant and builds drag path lists', () => {
    expect(BUBBLE_DRAG_MIME).toBe('application/x-bubble-paths');
    const a = makeFile('a.ts');
    const b = makeFile('b.ts');
    const selected = new Set([a.path, b.path]);

    expect(getDragPaths(a, selected)).toEqual([a.path, b.path]);
    expect(getDragPaths(makeFile('other.ts'), selected)).toEqual(['/root/other.ts']);
  });

  it('parses valid JSON drag payloads and rejects malformed input', () => {
    expect(parseDragPathsPayload('["/a","/b"]')).toEqual(['/a', '/b']);
    expect(parseDragPathsPayload('[]')).toBeNull();
    expect(parseDragPathsPayload('[123]')).toBeNull();
    expect(parseDragPathsPayload('{bad')).toBeNull();
    expect(parseDragPathsPayload('')).toBeNull();
  });

  it('guards against dropping a folder onto itself, its descendant, or This PC', () => {
    expect(isPathSelfOrDescendant('C:\\work\\sub\\deep', 'c:/work/sub')).toBe(true);
    expect(isPathSelfOrDescendant('C:\\work\\sub2', 'C:\\work\\sub')).toBe(false);
    expect(isPathSelfOrDescendant('/root/a', '/root/A')).toBe(false);

    expect(canDropPathsOnTarget(['C:\\work'], 'C:\\work')).toBe(false);
    expect(canDropPathsOnTarget(['C:\\work'], 'C:\\work\\nested')).toBe(false);
    expect(canDropPathsOnTarget(['C:\\work\\child'], THIS_PC_PATH)).toBe(false);
    expect(canDropPathsOnTarget(['C:\\work\\child'], 'C:\\other')).toBe(true);
    expect(canDropPathsOnTarget(['C:\\work\\child'], 'C:\\work')).toBe(true);
  });
});
