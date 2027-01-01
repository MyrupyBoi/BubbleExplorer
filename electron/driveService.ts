import type { ActionResult, DriveCommand } from '../shared/types';
import { callIsolatedHelper, hasHelper, HelperError } from './nativeHelper';

const COMMANDS: Record<DriveCommand, string> = {
  eject: 'eject',
  format: 'format',
  rename: 'volumeLabel',
  map: 'mapDrive',
  disconnect: 'disconnectDrive',
};

const WIN32_ACCESS_DENIED = 5;

/**
 * Ejects, formats, renames, maps or disconnects a drive. Windows asks for confirmation where it
 * matters: formatting always opens its own dialog. `ok: false` without an error means that the
 * user closed the dialog.
 */
export async function runDriveCommand(
  command: DriveCommand,
  target: string,
  options: { label?: string; hwnd?: number } = {}
): Promise<ActionResult> {
  if (!Object.hasOwn(COMMANDS, command)) return { ok: false, error: 'Unknown drive command.' };
  if (!hasHelper()) return { ok: false, error: 'This needs the Windows app.' };
  const { hwnd = 0, label } = options;
  const args = command === 'map' ? { path: target, hwnd } : { root: target, label, hwnd };
  try {
    return { ok: await callIsolatedHelper<boolean>(COMMANDS[command], args) };
  } catch (err) {
    if (command === 'rename' && err instanceof HelperError && err.win32 === WIN32_ACCESS_DENIED) {
      return { ok: false, error: 'Only an administrator can rename this drive.' };
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
