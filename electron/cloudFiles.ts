import fs from 'node:fs/promises';
import type { ActionResult } from '../shared/types';
import { readItems } from './directoryReader';
import { callHelper, hasHelper } from './nativeHelper';

const PINNED = 0x8_0000;
const UNPINNED = 0x10_0000;
const BATCH = 200;

async function* walk(targetPath: string): AsyncGenerator<string> {
  yield targetPath;
  const isFolder = await fs.lstat(targetPath).then(
    (stat) => stat.isDirectory() && !stat.isSymbolicLink(),
    () => false
  );
  if (!isFolder) return;
  const pending = [targetPath];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const item of await readItems(dir, { withDetails: false })) {
      yield item.path;
      if (item.kind === 'folder' && !item.isSymlink) pending.push(item.path);
    }
  }
}

/**
 * "Always keep on this device" (pinned) or "Free up space" for OneDrive and similar services. The
 * service sees the change and downloads or removes the contents. Nothing is deleted online.
 */
export async function setCloudPinned(paths: string[], pinned: boolean): Promise<ActionResult> {
  if (!hasHelper()) return { ok: false, error: 'This needs the Windows app.' };
  const change = pinned ? { add: PINNED, remove: UNPINNED } : { add: UNPINNED, remove: PINNED };
  let batch: string[] = [];
  const send = async (): Promise<void> => {
    if (batch.length > 0) await callHelper('setAttributes', { paths: batch, ...change });
    batch = [];
  };
  try {
    for (const targetPath of paths) {
      for await (const found of walk(targetPath)) {
        batch.push(found);
        if (batch.length >= BATCH) await send();
      }
    }
    await send();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
