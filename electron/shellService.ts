import fs from 'node:fs/promises';
import path from 'node:path';
import {
  THIS_PC_PATH,
  type ActionResult,
  type ShellMenuResult,
  type ShellVerb,
  type TransferResult,
} from '../shared/types';
import { callIsolatedHelper } from './nativeHelper';
import { writeShortcutLink } from './platformShell';
import { lstatOrNull } from './transferEngine';

const ALLOWED_VERBS: readonly ShellVerb[] = ['properties', 'print', 'runas'];

function checkPaths(paths: string[]): string[] {
  const valid = paths.filter((p) => typeof p === 'string' && p !== THIS_PC_PATH && path.isAbsolute(p));
  if (valid.length === 0 || valid.length !== paths.length) throw new Error('Select an item first.');
  return valid.map((p) => path.resolve(p));
}

function failure(err: unknown): { ok: false; error: string } {
  return { ok: false, error: err instanceof Error ? err.message : String(err) };
}

/** Opens the Windows context menu at the mouse pointer, and waits until it has closed. */
export async function showShellMenu(
  paths: string[],
  isBackground: boolean,
  hwnd: number
): Promise<ShellMenuResult> {
  try {
    const args = { paths: checkPaths(paths), background: isBackground, hwnd };
    return { ok: true, ...(await callIsolatedHelper<{ verb?: string }>('shellMenu', args)) };
  } catch (err) {
    return failure(err);
  }
}

export async function runShellVerb(
  paths: string[],
  verb: ShellVerb,
  hwnd: number
): Promise<ActionResult> {
  try {
    if (!ALLOWED_VERBS.includes(verb)) throw new Error('Unknown command.');
    await callIsolatedHelper('verb', { paths: checkPaths(paths), verb, hwnd });
    return { ok: true };
  } catch (err) {
    // Declining the administrator prompt is not an error.
    if ((err as { code?: string }).code === 'ECANCELED') return { ok: true };
    return failure(err);
  }
}

/** Creates "name - Shortcut" next to each item. */
export async function createShortcuts(targetPaths: string[]): Promise<TransferResult> {
  const createdPaths: string[] = [];
  const isWindows = process.platform === 'win32';
  let error: string | undefined;
  try {
    for (const target of checkPaths(targetPaths)) {
      const stem = `${path.basename(target) || target[0]} - Shortcut`;
      const extension = isWindows ? '.lnk' : '';
      let link = path.join(path.dirname(target), `${stem}${extension}`);
      for (let n = 2; await lstatOrNull(link); n += 1) {
        link = path.join(path.dirname(target), `${stem} (${n})${extension}`);
      }
      if (isWindows) writeShortcutLink(link, target);
      else await fs.symlink(target, link);
      createdPaths.push(link);
    }
  } catch (err) {
    error = failure(err).error;
  }
  return {
    ok: error === undefined,
    ...(error ? { error } : {}),
    createdPaths,
    ...(createdPaths.length > 0 ? { undoRecord: { kind: 'copy', createdPaths } } : {}),
  };
}
