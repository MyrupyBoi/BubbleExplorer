import type { ClipboardFiles, ClipboardMode, TransferResult } from '../shared/types';
import { saveNewFile } from './fsOperations';
import { callHelper, hasHelper } from './nativeHelper';
import { hasClipboardImage, readClipboardImage } from './platformShell';

/**
 * Files on the clipboard, shared with other programs through the Windows clipboard. Without the
 * native helper they stay inside the app, where all windows share them.
 */

let local: ClipboardFiles = { paths: [], mode: 'copy', hasImage: false, token: 0 };

interface HelperClipboard {
  sequence: number;
  paths: string[];
  cut: boolean;
  hasImage: boolean;
}

export async function readClipboardFiles(): Promise<ClipboardFiles> {
  if (!hasHelper()) {
    return { ...local, hasImage: local.paths.length === 0 && (await hasClipboardImage()) };
  }
  const found = await callHelper<HelperClipboard>('clipboardRead', {}, { timeoutMs: 5000 });
  return {
    paths: found.paths,
    mode: found.cut ? 'cut' : 'copy',
    hasImage: found.hasImage,
    token: found.sequence,
  };
}

export async function writeClipboardFiles(
  paths: string[],
  mode: ClipboardMode
): Promise<ClipboardFiles> {
  if (!hasHelper()) {
    local = { paths: [...paths], mode, hasImage: false, token: local.token + 1 };
    return local;
  }
  const { sequence } = await callHelper<{ sequence: number }>(
    'clipboardWrite',
    { paths, mode },
    { timeoutMs: 5000 }
  );
  return { paths, mode, hasImage: false, token: sequence };
}

/** Empties the clipboard after cut files were moved, unless something else was copied since. */
export async function clearClipboardFiles(token: number): Promise<void> {
  if (hasHelper()) await callHelper('clipboardClear', { sequence: token }, { timeoutMs: 5000 });
  else if (local.token === token) local = { ...local, paths: [], token: local.token + 1 };
}

/** Saves a copied picture, such as a screenshot, as a new file. */
export async function pasteClipboardImage(destDir: string): Promise<TransferResult> {
  const png = await readClipboardImage();
  if (!png) return { ok: false, error: 'There is no picture on the clipboard.', createdPaths: [] };
  return saveNewFile(destDir, 'Pasted image.png', png);
}
