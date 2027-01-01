import { isVirtualPath, type FsItem, type SortDirection, type SortField } from '../../shared/types';

/** Custom MIME type used for internal drag-and-drop between views, tabs, and Quick Access. */
export const BUBBLE_DRAG_MIME = 'application/x-bubble-paths';

const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'rs',
  'go',
  'java',
  'cs',
  'cpp',
  'cc',
  'cxx',
  'c',
  'h',
  'hpp',
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'sql',
  'ps1',
  'sh',
  'bat',
  'cmd',
]);

const JSON_EXTENSIONS = new Set(['json', 'yaml', 'yml', 'toml', 'xml']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz']);
const TEXT_EXTENSIONS = new Set(['md', 'txt', 'log', 'ini', 'cfg', 'conf', 'env', 'csv']);

const TYPE_LABELS: Record<string, string> = {
  ts: 'TypeScript File',
  tsx: 'TypeScript React File',
  js: 'JavaScript File',
  jsx: 'JavaScript React File',
  mjs: 'JavaScript Module',
  cjs: 'JavaScript Module',
  json: 'JSON File',
  yaml: 'YAML File',
  yml: 'YAML File',
  toml: 'TOML File',
  xml: 'XML File',
  html: 'HTML Document',
  htm: 'HTML Document',
  css: 'CSS Stylesheet',
  scss: 'SCSS Stylesheet',
  sass: 'Sass Stylesheet',
  md: 'Markdown Document',
  txt: 'Text Document',
  pdf: 'PDF Document',
  doc: 'Word Document',
  docx: 'Word Document',
  csv: 'CSV File',
  log: 'Log File',
  py: 'Python File',
  rs: 'Rust File',
  go: 'Go File',
  java: 'Java File',
  cs: 'C# File',
  cpp: 'C++ File',
  cc: 'C++ File',
  cxx: 'C++ File',
  c: 'C File',
  h: 'Header File',
  hpp: 'Header File',
  sh: 'Shell Script',
  ps1: 'PowerShell Script',
  bat: 'Batch Script',
  cmd: 'Command Script',
  sql: 'SQL File',
  ini: 'Config File',
  cfg: 'Config File',
  conf: 'Config File',
  env: 'Environment File',
  png: 'PNG Image',
  jpg: 'JPEG Image',
  jpeg: 'JPEG Image',
  gif: 'GIF Image',
  webp: 'WebP Image',
  svg: 'SVG Image',
  bmp: 'BMP Image',
  ico: 'Icon Image',
  zip: 'ZIP Archive',
  rar: 'RAR Archive',
  '7z': '7-Zip Archive',
  tar: 'TAR Archive',
  gz: 'GZip Archive',
  bz2: 'BZip2 Archive',
  xz: 'XZ Archive',
  mp3: 'MP3 Audio',
  wav: 'WAV Audio',
  flac: 'FLAC Audio',
  ogg: 'OGG Audio',
  m4a: 'M4A Audio',
  mp4: 'MP4 Video',
  mkv: 'MKV Video',
  avi: 'AVI Video',
  mov: 'MOV Video',
  webm: 'WebM Video',
  exe: 'Application',
  msi: 'Installer Package',
  dll: 'Dynamic Link Library',
};

const KIND_ORDER: Record<FsItem['kind'], number> = {
  drive: 0,
  folder: 1,
  file: 2,
};

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

export type FileIconCategory =
  | 'drive'
  | 'folder'
  | 'json'
  | 'code'
  | 'image'
  | 'archive'
  | 'text'
  | 'file';

/** Normalizes a file extension to lowercase without a leading dot. */
export function getNormalizedExt(ext?: string): string {
  if (!ext) return '';
  return ext.trim().replace(/^\.+/, '').toLowerCase();
}

/** Returns true when an extension corresponds to a previewable raster/vector image. */
export function isImageExtension(ext?: string): boolean {
  return IMAGE_EXTENSIONS.has(getNormalizedExt(ext));
}

/** Maps a filesystem item to a coarse icon bucket for consistent view rendering. */
export function getFileIconCategory(item: FsItem): FileIconCategory {
  if (item.kind === 'drive') return 'drive';
  if (item.kind === 'folder') return 'folder';
  const ext = getNormalizedExt(item.extension);
  if (JSON_EXTENSIONS.has(ext)) return 'json';
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (ARCHIVE_EXTENSIONS.has(ext)) return 'archive';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  return 'file';
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

/** Formats a byte count into a compact human-readable label (e.g. "1.5 MB"). */
export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIdx]}`;
}

/** Formats a Unix timestamp in milliseconds as a concise local date/time string. */
export function formatDateShort(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  try {
    return shortDateFormatter.format(new Date(ms));
  } catch {
    return '';
  }
}

/** Returns a Windows Explorer-style descriptive type label for a filesystem item. */
export function getItemTypeLabel(item: FsItem): string {
  if (item.kind === 'drive') {
    const driveType = item.driveMeta?.driveType?.trim();
    return driveType || 'Local Disk';
  }
  if (item.kind === 'folder') {
    return 'File folder';
  }
  const ext = getNormalizedExt(item.extension);
  if (!ext) return 'File';
  return TYPE_LABELS[ext] ?? `${ext.toUpperCase()} File`;
}

/** Returns used drive capacity percentage (0..100), or null when unavailable. */
export function getDriveUsageRatio(item: FsItem): number | null {
  if (
    item.kind !== 'drive' ||
    !item.driveMeta?.totalBytes ||
    item.driveMeta.totalBytes <= 0 ||
    item.driveMeta.freeBytes === undefined
  ) {
    return null;
  }
  const used = item.driveMeta.totalBytes - item.driveMeta.freeBytes;
  return Math.min(100, Math.max(0, (used / item.driveMeta.totalBytes) * 100));
}

function getDriveSortKey(item: FsItem): string {
  return item.driveMeta?.letter?.trim() || item.path;
}

function compareOptionalNumberMissingLast(
  aVal: number | undefined,
  bVal: number | undefined,
  dir: number
): number | null {
  const aValid = aVal !== undefined && Number.isFinite(aVal);
  const bValid = bVal !== undefined && Number.isFinite(bVal);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  if (aVal === bVal) return 0;
  return aVal < bVal ? -dir : dir;
}

/**
 * Returns a new array sorted by the requested column and direction without mutating input.
 * Always keeps drives first, then folders, then files (matching Windows Explorer).
 */
export function sortFsItems(
  items: FsItem[],
  sortBy: SortField,
  sortDirection: SortDirection
): FsItem[] {
  const dir = sortDirection === 'asc' ? 1 : -1;

  return [...items].sort((a, b) => {
    const kindDiff = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    if (kindDiff !== 0) return kindDiff;

    let result = 0;

    if (a.kind === 'drive') {
      if (sortBy === 'size') {
        const sizeCmp = compareOptionalNumberMissingLast(
          a.driveMeta?.totalBytes,
          b.driveMeta?.totalBytes,
          dir
        );
        result = sizeCmp ?? 0;
      } else if (sortBy === 'modified') {
        const modCmp = compareOptionalNumberMissingLast(a.modifiedMs, b.modifiedMs, dir);
        result = modCmp ?? 0;
      } else if (sortBy === 'type') {
        result = naturalCollator.compare(getItemTypeLabel(a), getItemTypeLabel(b)) * dir;
      } else {
        result = naturalCollator.compare(getDriveSortKey(a), getDriveSortKey(b)) * dir;
      }

      if (result === 0) {
        result = naturalCollator.compare(getDriveSortKey(a), getDriveSortKey(b));
      }
      return result !== 0 ? result : naturalCollator.compare(a.path, b.path);
    }

    switch (sortBy) {
      case 'name':
        result = naturalCollator.compare(a.name, b.name) * dir;
        break;
      case 'modified': {
        const modCmp = compareOptionalNumberMissingLast(a.modifiedMs, b.modifiedMs, dir);
        result = modCmp ?? 0;
        break;
      }
      case 'created':
        result = compareOptionalNumberMissingLast(a.createdMs, b.createdMs, dir) ?? 0;
        break;
      case 'size':
        if (a.kind === 'folder') {
          result = naturalCollator.compare(a.name, b.name) * dir;
        } else {
          const sizeCmp = compareOptionalNumberMissingLast(a.sizeBytes, b.sizeBytes, dir);
          result = sizeCmp ?? 0;
        }
        break;
      case 'type':
        result = naturalCollator.compare(getItemTypeLabel(a), getItemTypeLabel(b)) * dir;
        break;
    }

    if (result === 0) {
      result = naturalCollator.compare(a.name, b.name);
    }
    return result !== 0 ? result : naturalCollator.compare(a.path, b.path);
  });
}

function compileWildcardRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const source = `^${escaped.replace(/\*/g, '.*').replace(/\?/g, '.')}$`;
  return new RegExp(source, 'i');
}

/**
 * Filters items by case-insensitive substring match, or anchored glob matching
 * when the trimmed query contains `*` or `?` wildcards (e.g. `*.ts`, `report_??`).
 */
export function filterFsItems(items: FsItem[], query: string): FsItem[] {
  const trimmed = query.trim();
  if (!trimmed) return items;

  if (trimmed.includes('*') || trimmed.includes('?')) {
    const regex = compileWildcardRegex(trimmed);
    return items.filter((item) => regex.test(item.name));
  }

  const lower = trimmed.toLowerCase();
  return items.filter((item) => item.name.toLowerCase().includes(lower));
}

/** Sums `sizeBytes` across all selected file items present in `items`. */
export function sumSelectedBytes(items: FsItem[], selectedPaths: ReadonlySet<string>): number {
  if (selectedPaths.size === 0) return 0;
  let total = 0;
  for (const item of items) {
    if (
      item.kind === 'file' &&
      selectedPaths.has(item.path) &&
      item.sizeBytes !== undefined &&
      Number.isFinite(item.sizeBytes) &&
      item.sizeBytes > 0
    ) {
      total += item.sizeBytes;
    }
  }
  return total;
}

/** Computes the list of paths to include when dragging an item. */
export function getDragPaths(item: FsItem, selectedPaths: ReadonlySet<string>): string[] {
  if (selectedPaths.has(item.path) && selectedPaths.size > 0) {
    return Array.from(selectedPaths);
  }
  return [item.path];
}

/** Parses JSON payload stored under `BUBBLE_DRAG_MIME`, returning null if invalid. */
export function parseDragPathsPayload(raw: string): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (entry): entry is string => typeof entry === 'string' && entry.length > 0
    );
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

function normalizePathForComparison(raw: string): { value: string; isWindows: boolean } {
  const isWindows = raw.includes('\\') || /^[a-zA-Z]:/.test(raw);
  let value = raw.replace(/\\/g, '/');
  if (value.length > 1) {
    value = value.replace(/\/+$/, '');
  }
  if (/^[a-zA-Z]:$/.test(value)) {
    value = `${value}/`;
  }
  return { value, isWindows };
}

/** Returns true when `candidatePath` is the same path as, or nested inside, `ancestorPath`. */
export function isPathSelfOrDescendant(candidatePath: string, ancestorPath: string): boolean {
  const candidate = normalizePathForComparison(candidatePath);
  const ancestor = normalizePathForComparison(ancestorPath);
  const caseInsensitive = candidate.isWindows || ancestor.isWindows;
  const candVal = caseInsensitive ? candidate.value.toLowerCase() : candidate.value;
  const ancVal = caseInsensitive ? ancestor.value.toLowerCase() : ancestor.value;

  if (!candVal || !ancVal) return false;
  if (candVal === ancVal) return true;
  if (ancVal === '/' || /^[a-z]:\/$/.test(ancVal)) {
    return candVal.startsWith(ancVal);
  }
  return candVal.startsWith(`${ancVal}/`);
}

/** Guards against dropping items onto This PC, onto themselves, or into their own descendants. */
export function canDropPathsOnTarget(
  sourcePaths: readonly string[],
  destFolderPath: string
): boolean {
  if (!destFolderPath || isVirtualPath(destFolderPath) || sourcePaths.length === 0) {
    return false;
  }
  return !sourcePaths.some((src) => isPathSelfOrDescendant(destFolderPath, src));
}

// Tracks the in-flight internal drag paths because browsers hide DataTransfer.getData() during dragover.
let activeInternalDragPaths: string[] = [];

export function setActiveInternalDragPaths(paths: readonly string[]): void {
  activeInternalDragPaths = paths.length > 0 ? [...paths] : [];
}

export function getActiveInternalDragPaths(): readonly string[] {
  return activeInternalDragPaths;
}
