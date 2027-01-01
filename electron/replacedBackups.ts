import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getUserDataPath, trashItem } from './platformShell';

/**
 * Files that a transfer replaces are moved here instead of being deleted, so undo can put them
 * back. A journal in the userData folder lists every batch. Batches left from an earlier run have
 * no undo entry any more; `disposeStaleBackups()` sends them to the Recycle Bin.
 */

const BACKUP_FOLDER = '.BubbleExplorer-replaced';
const JOURNAL_NAME = 'replaced-backups.json';
/** Volumes without a Recycle Bin: keep a stale batch this long before removing it for good. */
const MAX_UNTRASHABLE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface JournalEntry {
  dir: string;
  createdMs: number;
}

function journalPath(): string {
  return path.join(getUserDataPath(), JOURNAL_NAME);
}

function readJournal(): JournalEntry[] {
  try {
    const parsed = JSON.parse(fsSync.readFileSync(journalPath(), 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is JournalEntry =>
        Boolean(entry) &&
        typeof (entry as JournalEntry).dir === 'string' &&
        typeof (entry as JournalEntry).createdMs === 'number' &&
        // Only ever touch folders this module created.
        path.basename(path.dirname((entry as JournalEntry).dir)) === BACKUP_FOLDER
    );
  } catch {
    return [];
  }
}

function writeJournal(entries: JournalEntry[]): void {
  const target = journalPath();
  fsSync.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp`;
  fsSync.writeFileSync(temp, JSON.stringify(entries, null, 2), 'utf8');
  fsSync.renameSync(temp, target);
}

function batchName(now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '.');
  return `Files replaced ${stamp} ${Math.random().toString(36).slice(2, 7)}`;
}

function hideOnWindows(dir: string): void {
  if (process.platform === 'win32') {
    execFile('attrib.exe', ['+h', dir], { windowsHide: true }, () => {});
  }
}

/** Collects everything one transfer replaces under a single folder on the same volume. */
export class BackupBatch {
  private dir: string | null = null;
  private readonly name = batchName(new Date());

  constructor(private readonly destDir: string) {}

  /** Same-volume locations, best first, so stashing is an instant rename. */
  private candidateParents(): string[] {
    const parents = [getUserDataPath()];
    if (process.platform === 'win32') parents.push(path.parse(this.destDir).root);
    parents.push(this.destDir);
    return parents.map((parent) => path.join(parent, BACKUP_FOLDER));
  }

  /** Moves `existing` out of the way and returns where it went. Never copies or deletes. */
  async stash(existing: string): Promise<string> {
    const relative = path.relative(this.destDir, existing);
    if (this.dir) return this.moveInto(this.dir, existing, relative);

    let lastError: unknown = new Error('No backup location is available.');
    for (const parent of this.candidateParents()) {
      const dir = path.join(parent, this.name);
      try {
        await fs.mkdir(dir, { recursive: true });
      } catch (err) {
        lastError = err;
        continue;
      }
      try {
        // Journal first: a crash right after the move must not orphan the backup.
        writeJournal([...readJournal(), { dir, createdMs: Date.now() }]);
        const stashed = await this.moveInto(dir, existing, relative);
        this.dir = dir;
        hideOnWindows(parent);
        return stashed;
      } catch (err) {
        lastError = err;
        await removeIfEmpty(dir);
      }
    }
    throw lastError;
  }

  private async moveInto(dir: string, existing: string, relative: string): Promise<string> {
    const target = path.join(dir, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.rename(existing, target);
    return target;
  }
}

/** Removes the empty folders left in a batch, and forgets the batch once nothing is in it. */
async function removeIfEmpty(batchDir: string): Promise<void> {
  const prune = async (dir: string): Promise<boolean> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    let empty = true;
    for (const entry of entries) {
      const removed = entry.isDirectory() && (await prune(path.join(dir, entry.name)));
      if (!removed) empty = false;
    }
    if (empty) await fs.rmdir(dir);
    return empty;
  };
  try {
    if (!(await prune(batchDir))) return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return;
  }
  await fs.rmdir(path.dirname(batchDir)).catch(() => {});
  try {
    writeJournal(readJournal().filter((entry) => entry.dir !== batchDir));
  } catch {
    // A stale journal line is harmless; the next launch drops it.
  }
}

/** Finds the batch a stashed file belongs to and cleans it up if it is now empty. */
export async function releaseBackup(backupPath: string): Promise<void> {
  const entry = readJournal().find((e) => {
    const rel = path.relative(e.dir, backupPath);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  if (entry) await removeIfEmpty(entry.dir);
}

/**
 * Sends batches from earlier runs to the Recycle Bin. Run once at startup, before any transfer:
 * the undo history lives in memory, so nothing can refer to them any more.
 */
export async function disposeStaleBackups(now = Date.now()): Promise<void> {
  for (const entry of readJournal()) {
    await removeIfEmpty(entry.dir);
    try {
      await fs.lstat(entry.dir);
    } catch {
      continue;
    }
    try {
      await trashItem(entry.dir);
    } catch {
      if (now - entry.createdMs < MAX_UNTRASHABLE_AGE_MS) continue;
      await fs.rm(entry.dir, { recursive: true, force: true }).catch(() => {});
    }
    await removeIfEmpty(entry.dir);
  }
}
