import path from 'node:path';
import { isOnlineOnly } from './directoryReader';
import { createThumbnail, readFileIcon } from './platformShell';

/** A small picture of the file's contents from Windows, or null if it has none for this type. */
export async function getThumbnail(filePath: string, size: number): Promise<string | null> {
  const pixels = Math.min(512, Math.max(32, Math.round(size) || 256));
  // Reading the contents would download the file.
  if (await isOnlineOnly(filePath)) return null;
  return createThumbnail(path.resolve(filePath), pixels).catch(() => null);
}

/** The icon that Windows shows for the file. */
export async function getFileIcon(filePath: string): Promise<string | null> {
  return readFileIcon(path.resolve(filePath)).catch(() => null);
}
