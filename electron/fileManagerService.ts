import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ActionResult, FileManagerStatus } from '../shared/types';
import {
  decodeRegFile,
  encodeRegFile,
  formatRegFile,
  getRegValue,
  parseRegFile,
  readRegString,
  regString,
  type RegChange,
  type RegSnapshot,
} from './regFile';

/**
 * Makes folders, drives and Win+E open in BubbleExplorer, using per-user keys only.
 *
 * Previous values are recorded before anything is written. Turning the setting off puts them back
 * and removes only keys that this module created and that hold nothing else.
 */

export const VERB = 'BubbleExplorer';
const CLASSES = 'HKEY_CURRENT_USER\\Software\\Classes';
const WIN_E_CLSID = `${CLASSES}\\CLSID\\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}`;
/** Subtrees that are read and may be changed. `Folder` is left out: it covers Control Panel too. */
export const MANAGED_ROOTS = [`${CLASSES}\\Directory\\shell`, `${CLASSES}\\Drive\\shell`, WIN_E_CLSID];
const EXE_NAME = 'bubbleexplorer.exe';

interface RegValue {
  key: string;
  name: string;
  data: string;
}

/** Every value the setting writes. */
export function buildRegistryPlan(exePath: string): RegValue[] {
  const openFolder = regString(`"${exePath}" "%1"`);
  const plan: RegValue[] = [];
  for (const target of ['Directory', 'Drive']) {
    const shell = `${CLASSES}\\${target}\\shell`;
    plan.push(
      { key: shell, name: '', data: regString(VERB) },
      { key: `${shell}\\${VERB}`, name: '', data: regString('Open in BubbleExplorer') },
      { key: `${shell}\\${VERB}`, name: 'Icon', data: regString(`"${exePath}",0`) },
      { key: `${shell}\\${VERB}\\command`, name: '', data: openFolder },
      // Programs that ask for `open` by name ignore the default verb, so it is registered as well.
      { key: `${shell}\\open\\command`, name: '', data: openFolder }
    );
  }
  const winE = `${WIN_E_CLSID}\\shell\\opennewwindow\\command`;
  plan.push(
    { key: winE, name: '', data: regString(`"${exePath}"`) },
    // An empty DelegateExecute hides the built-in handler, so the command above is used.
    { key: winE, name: 'DelegateExecute', data: regString('') }
  );
  return plan;
}

interface BackupEntry {
  key: string;
  name: string;
  /** Raw data before the change, or `null` if the value did not exist. */
  previous: string | null;
  written: string;
}

export interface FileManagerBackup {
  version: 1;
  entries: BackupEntry[];
  /** Keys that did not exist before, deepest last. */
  createdKeys: string[];
}

/** Every key from a managed root down to `key`, outermost first. */
function keyChain(key: string): string[] {
  const parts = key.split('\\');
  const chain: string[] = [];
  // Software\Classes always exists; everything below it might not.
  for (let i = CLASSES.split('\\').length + 1; i <= parts.length; i += 1) {
    chain.push(parts.slice(0, i).join('\\'));
  }
  return chain;
}

function isOurs(data: string | undefined, entry?: { written: string }): boolean {
  if (data === undefined) return false;
  if (entry && data === entry.written) return true;
  const text = readRegString(data);
  return text !== null && (text === VERB || text.toLowerCase().includes(EXE_NAME));
}

/** Records what the plan is about to overwrite. An earlier backup wins, so repairs keep the original. */
export function createBackup(
  current: RegSnapshot,
  plan: RegValue[],
  earlier: FileManagerBackup | null,
  existingKeys: (key: string) => boolean
): FileManagerBackup {
  const earlierEntries = new Map(
    (earlier?.entries ?? []).map((e) => [`${e.key}|${e.name}`.toLowerCase(), e])
  );
  const entries = plan.map(({ key, name, data }): BackupEntry => {
    const existing = getRegValue(current, key, name);
    const before = earlierEntries.get(`${key}|${name}`.toLowerCase());
    const stillOurs = existing === before?.written || isOurs(existing);
    const previous = before && stillOurs ? before.previous : stillOurs ? null : (existing ?? null);
    return { key, name, previous, written: data };
  });
  const created = new Map((earlier?.createdKeys ?? []).map((key) => [key.toLowerCase(), key]));
  for (const { key } of plan) {
    for (const ancestor of keyChain(key)) {
      const isOurVerb = ancestor.toLowerCase().includes(`\\shell\\${VERB.toLowerCase()}`);
      if (isOurVerb || !existingKeys(ancestor)) created.set(ancestor.toLowerCase(), ancestor);
    }
  }
  return {
    version: 1,
    entries,
    createdKeys: [...created.values()].sort((a, b) => a.length - b.length),
  };
}

/** Works out how to undo the setting, leaving alone anything another program changed since. */
export function planRestore(
  current: RegSnapshot,
  backup: FileManagerBackup
): { changes: RegChange[]; deletedKeys: string[] } {
  const changes: RegChange[] = [];
  const remaining = new Map<string, Set<string>>();
  for (const [key, { values }] of current) remaining.set(key, new Set(values.keys()));

  for (const entry of backup.entries) {
    const existing = getRegValue(current, entry.key, entry.name);
    if (!isOurs(existing, entry)) continue;
    changes.push({ key: entry.key, name: entry.name, data: entry.previous });
    if (entry.previous === null) remaining.get(entry.key.toLowerCase())?.delete(entry.name);
  }

  const deletedKeys: string[] = [];
  for (const key of [...backup.createdKeys].sort((a, b) => b.length - a.length)) {
    const lower = key.toLowerCase();
    if (!remaining.has(lower)) continue;
    const hasValues = (remaining.get(lower)?.size ?? 0) > 0;
    const hasSubkeys = [...remaining.keys()].some((other) => other.startsWith(`${lower}\\`));
    if (hasValues || hasSubkeys) continue;
    deletedKeys.push(key);
    remaining.delete(lower);
  }
  const gone = new Set(deletedKeys.map((key) => key.toLowerCase()));
  return { changes: changes.filter((c) => !gone.has(c.key.toLowerCase())), deletedKeys };
}

/** Used when the backup file is missing: removes our values and nothing else. */
export function backupFromPlan(plan: RegValue[]): FileManagerBackup {
  return createBackup(new Map(), plan, null, () => false);
}

export function readState(current: RegSnapshot, exePath: string): FileManagerStatus['state'] {
  const plan = buildRegistryPlan(exePath);
  const matches = (value: RegValue): boolean =>
    (getRegValue(current, value.key, value.name) ?? '').toLowerCase() === value.data.toLowerCase();
  const essential = plan.filter((value) => value.name !== 'Icon');
  if (essential.every(matches)) return 'on';
  const defaults = plan.filter((value) => value.data === regString(VERB));
  // Folders point at us, but the command behind them is missing or names another location.
  return defaults.some(matches) ? 'needsRepair' : 'off';
}

// --- Registry access -----------------------------------------------------------------------------

export interface RegistryAccess {
  /** Reads the given subtrees. Missing keys are simply absent from the result. */
  read: (roots: string[]) => Promise<RegSnapshot>;
  keyExists: (key: string) => Promise<boolean>;
  importText: (regText: string) => Promise<void>;
}

const regExe = (): string =>
  path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');

function runReg(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(regExe(), args, { windowsHide: true, timeout: 15_000 }, (error, _stdout, stderr) => {
      if (error && typeof error.code !== 'number') reject(error);
      else resolve({ code: error ? Number(error.code) : 0, stderr: String(stderr).trim() });
    });
  });
}

async function withTempFile<T>(run: (file: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-reg-'));
  try {
    return await run(path.join(dir, 'data.reg'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export const windowsRegistry: RegistryAccess = {
  keyExists: async (key) => (await runReg(['query', key, '/ve'])).code === 0 || (await runReg(['query', key])).code === 0,
  read: (roots) =>
    withTempFile(async (file) => {
      const snapshot: RegSnapshot = new Map();
      for (const root of roots) {
        const { code, stderr } = await runReg(['export', root, file, '/y']);
        if (code !== 0) {
          if (await windowsRegistry.keyExists(root)) {
            throw new Error(`Windows could not read ${root}. ${stderr}`);
          }
          continue;
        }
        for (const [key, value] of parseRegFile(decodeRegFile(await fs.readFile(file)))) {
          snapshot.set(key, value);
        }
      }
      return snapshot;
    }),
  importText: (regText) =>
    withTempFile(async (file) => {
      await fs.writeFile(file, encodeRegFile(regText));
      const { code, stderr } = await runReg(['import', file]);
      if (code !== 0) throw new Error(`Windows refused the registry change. ${stderr}`);
    }),
};

// --- Service -------------------------------------------------------------------------------------

const BACKUP_FILE = 'file-manager-backup.json';
export const MANUAL_RESTORE_FILE = 'Restore File Explorer.reg';

export class FileManagerService {
  constructor(
    private readonly exePath: string,
    private readonly dataDir: string,
    private readonly registry: RegistryAccess = windowsRegistry
  ) {}

  private get backupPath(): string {
    return path.join(this.dataDir, BACKUP_FILE);
  }

  private async loadBackup(): Promise<FileManagerBackup | null> {
    try {
      const parsed = JSON.parse(await fs.readFile(this.backupPath, 'utf8')) as FileManagerBackup;
      return parsed.version === 1 && Array.isArray(parsed.entries) ? parsed : null;
    } catch {
      return null;
    }
  }

  async status(): Promise<FileManagerStatus> {
    try {
      const state = readState(await this.registry.read(MANAGED_ROOTS), this.exePath);
      return { supported: true, state };
    } catch (err) {
      return { supported: true, state: 'off', error: messageOf(err) };
    }
  }

  async enable(): Promise<ActionResult> {
    try {
      const plan = buildRegistryPlan(this.exePath);
      const before = await this.registry.read(MANAGED_ROOTS);
      const existing = new Set(before.keys());
      for (const key of new Set(plan.flatMap((value) => keyChain(value.key)))) {
        if (!existing.has(key.toLowerCase()) && (await this.registry.keyExists(key))) {
          existing.add(key.toLowerCase());
        }
      }
      const backup = createBackup(before, plan, await this.loadBackup(), (key) =>
        existing.has(key.toLowerCase())
      );
      await this.writeBackup(backup);
      try {
        await this.registry.importText(formatRegFile(plan));
        const after = await this.registry.read(MANAGED_ROOTS);
        if (readState(after, this.exePath) !== 'on') {
          throw new Error('Windows did not keep the change. Security software may be blocking it.');
        }
      } catch (err) {
        await this.restore(backup);
        throw err;
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: messageOf(err) };
    }
  }

  async disable(): Promise<ActionResult> {
    try {
      const backup = (await this.loadBackup()) ?? backupFromPlan(buildRegistryPlan(this.exePath));
      await this.restore(backup);
      const state = readState(await this.registry.read(MANAGED_ROOTS), this.exePath);
      if (state !== 'off') throw new Error('Some settings could not be restored.');
      await fs.rm(this.backupPath, { force: true });
      await fs.rm(path.join(this.dataDir, MANUAL_RESTORE_FILE), { force: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: messageOf(err) };
    }
  }

  private async restore(backup: FileManagerBackup): Promise<void> {
    const current = await this.registry.read(MANAGED_ROOTS);
    // createdKeys may sit above the managed roots, where only existence is known.
    for (const key of backup.createdKeys) {
      if (!current.has(key.toLowerCase()) && (await this.registry.keyExists(key))) {
        current.set(key.toLowerCase(), { path: key, values: new Map() });
      }
    }
    const { changes, deletedKeys } = planRestore(current, backup);
    if (changes.length + deletedKeys.length === 0) return;
    await this.registry.importText(formatRegFile(changes, deletedKeys));
  }

  private async writeBackup(backup: FileManagerBackup): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    const temp = `${this.backupPath}.tmp`;
    await fs.writeFile(temp, JSON.stringify(backup, null, 2), 'utf8');
    await fs.rename(temp, this.backupPath);
    // The same restore as a file that works by double-clicking, for when the app won't start.
    const asWritten: RegSnapshot = new Map();
    for (const { key, name, written } of backup.entries) {
      const entry = asWritten.get(key.toLowerCase()) ?? { path: key, values: new Map() };
      entry.values.set(name, written);
      asWritten.set(key.toLowerCase(), entry);
    }
    const { changes } = planRestore(asWritten, { ...backup, createdKeys: [] });
    // An `open` key without a command would break folders, so the keys go as well as the values.
    const ownVerbs = backup.createdKeys.filter((key) => /\\shell\\[^\\]+$/.test(key));
    const text = formatRegFile(
      changes.filter((c) => !ownVerbs.some((own) => c.key.startsWith(`${own}\\`) || c.key === own)),
      ownVerbs
    );
    await fs.writeFile(path.join(this.dataDir, MANUAL_RESTORE_FILE), encodeRegFile(text));
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True if the restore switch has anything to do, without starting `reg.exe`. */
export function hasBackup(dataDir: string): boolean {
  return fsSync.existsSync(path.join(dataDir, BACKUP_FILE));
}
