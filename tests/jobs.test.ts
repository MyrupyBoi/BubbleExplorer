import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobStatus } from '../shared/types';
import { copyItems, deleteItemsPermanent, moveItems, undoOperation } from '../electron/fsOperations';
import { JobManager, type Job } from '../electron/jobs';
import { describeJob, formatTimeLeft } from '../src/components/JobsPanel';

const MB = 1024 * 1024;

describe('jobs', () => {
  let dir: string;
  let jobs: JobManager;
  const at = (...parts: string[]): string => path.join(dir, ...parts);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-jobs-'));
    jobs = new JobManager();
    await fs.mkdir(at('from'));
    await fs.mkdir(at('to'));
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  const until = async (check: () => unknown): Promise<void> => {
    for (const end = Date.now() + 4000; Date.now() < end; ) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('Timed out');
  };
  const copy = (names: string[], onStart?: (job: Job) => void) =>
    jobs.run({ kind: 'copy', label: 'Copying' }, (job) => {
      onStart?.(job);
      return copyItems(names.map((name) => at('from', name)), at('to'), 'ask', {}, job);
    });
  it('counts files and bytes, and ends with nothing running', async () => {
    await fs.mkdir(at('from', 'sub'));
    await fs.writeFile(at('from', 'sub', 'one.bin'), Buffer.alloc(3000));
    await fs.writeFile(at('from', 'sub', 'two.bin'), Buffer.alloc(2000));
    let last: JobStatus | undefined;
    const result = await jobs.run({ kind: 'copy', label: 'Copying' }, async (job) => {
      const outcome = await copyItems([at('from', 'sub')], at('to'), 'ask', {}, job);
      await until(() => job.status().bytesTotal !== undefined || job.status().bytesDone === 5000);
      last = job.status();
      return outcome;
    });
    expect(result.ok).toBe(true);
    expect(last).toMatchObject({ bytesDone: 5000, itemsDone: 3, state: 'running' });
    expect(jobs.list()).toEqual([]);
  });

  it('cancels in the middle of a large file, leaving no partial file and the source intact', async () => {
    await fs.writeFile(at('from', 'small.txt'), 'small');
    // Windows copies so fast that a smaller file could be finished before the cancel arrives.
    const size = process.platform === 'win32' ? 3072 * MB : 40 * MB;
    await fs.writeFile(at('from', 'big.bin'), '');
    await fs.truncate(at('from', 'big.bin'), size);
    const running = copy(['small.txt', 'big.bin'], (job) => {
      const original = job.onBytes;
      job.onBytes = (delta) => {
        original(delta);
        if (job.status().bytesDone > 10 * MB) jobs.control(job.id, 'cancel');
      };
    });
    const result = await running;
    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(await fs.readdir(at('to'))).toEqual(['small.txt']);
    expect((await fs.stat(at('from', 'big.bin'))).size).toBe(size);
    // What had been finished can still be undone.
    expect(result.undoRecord).toEqual({ kind: 'copy', createdPaths: [at('to', 'small.txt')] });
  });

  it('pauses and resumes', async () => {
    await fs.writeFile(at('from', 'a.bin'), Buffer.alloc(30 * MB, 1));
    const running = copy(['a.bin'], (job) => jobs.control(job.id, 'pause'));
    await until(() => jobs.list()[0]?.state === 'paused');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(jobs.list()[0].bytesDone).toBe(0);
    jobs.control(jobs.list()[0].id, 'resume');
    expect((await running).ok).toBe(true);
    expect((await fs.stat(at('to', 'a.bin'))).size).toBe(30 * MB);
  });

  it('asks about a failing file, and keeps going after Retry or Skip', async () => {
    await fs.writeFile(at('from', 'a.txt'), 'a');
    await fs.writeFile(at('from', 'c.txt'), 'c');
    const real = at('from', 'b.txt');
    const sources = ['a.txt', 'b.txt', 'c.txt'].map((name) => at('from', name));
    const start = () =>
      jobs.run({ kind: 'copy', label: 'Copying' }, async (job) => {
        // Gone between planning and copying, like a file that another program deletes.
        await fs.writeFile(real, 'b');
        const original = job.onItem;
        job.onItem = (src) => {
          original(src);
          if (src.endsWith('a.txt')) rmSync(real);
        };
        return copyItems(sources, at('to'), 'replace', {}, job);
      });

    const skipped = start();
    await until(() => jobs.list()[0]?.state === 'waiting');
    expect(jobs.list()[0].problem).toMatchObject({ path: real, message: 'It no longer exists.' });
    jobs.control(jobs.list()[0].id, 'skip');
    expect(await skipped).toMatchObject({ ok: true, skippedCount: 1 });
    expect((await fs.readdir(at('to'))).sort()).toEqual(['a.txt', 'c.txt']);

    await fs.rm(at('to'), { recursive: true });
    await fs.mkdir(at('to'));
    const retried = start();
    await until(() => jobs.list()[0]?.state === 'waiting');
    await fs.writeFile(real, 'back');
    jobs.control(jobs.list()[0].id, 'retry');
    expect((await retried).ok).toBe(true);
    expect(await fs.readFile(at('to', 'b.txt'), 'utf8')).toBe('back');
  });

  it('keeps a folder when something in it was skipped while deleting', async () => {
    await fs.mkdir(at('from', 'sub'));
    await fs.writeFile(at('from', 'sub', 'keep.txt'), 'keep');
    await fs.writeFile(at('from', 'sub', 'gone.txt'), 'gone');
    const result = await deleteItemsPermanent([at('from', 'sub')], {
      onItem: (target) => {
        if (target.endsWith('keep.txt')) throw new Error('refused');
      },
      onError: async () => 'skip',
    });
    expect(result.ok).toBe(true);
    expect(await fs.readdir(at('from', 'sub'))).toEqual(['keep.txt']);
  });

  it('deletes links without touching what they point to', async () => {
    await fs.mkdir(at('from', 'sub'));
    await fs.writeFile(at('to', 'precious.txt'), 'x');
    await fs.symlink(at('to'), at('from', 'sub', 'link'), 'junction');
    expect((await deleteItemsPermanent([at('from', 'sub')])).ok).toBe(true);
    expect(await fs.readdir(at('to'))).toEqual(['precious.txt']);
    expect(await fs.readdir(at('from'))).toEqual([]);
  });

  it('a cancelled undo keeps the rest undoable', async () => {
    await fs.writeFile(at('from', 'a.txt'), 'a');
    const moved = await moveItems([at('from', 'a.txt')], at('to'));
    const controller = new AbortController();
    controller.abort();
    const undone = await undoOperation(moved.undoRecord!, { signal: controller.signal });
    expect(undone.ok).toBe(false);
    expect(undone.remainingRecord).toEqual(moved.undoRecord);
    expect(await undoOperation(undone.remainingRecord!)).toEqual({ ok: true });
  });

  it('runs three at a time, and a queued job can be cancelled', async () => {
    const release: Array<() => void> = [];
    const hold = () =>
      jobs.run({ kind: 'copy', label: 'x', owner: 1 }, () => new Promise<void>((r) => release.push(r)));
    const held = [hold(), hold(), hold()];
    const queued = jobs.run({ kind: 'copy', label: 'queued', owner: 2 }, (job) => job.checkpoint());
    await until(() => release.length === 3);
    expect(jobs.list(2)[0].state).toBe('queued');
    expect(jobs.list(1)).toHaveLength(3);
    jobs.control(jobs.list(2)[0].id, 'cancel', 1);
    expect(jobs.list(2)).toHaveLength(1);
    jobs.control(jobs.list(2)[0].id, 'cancel', 2);
    await expect(queued).rejects.toThrow('Cancelled.');
    // The cancelled one must not use up the turn of the next in line.
    const next = hold();
    release[0]();
    await until(() => release.length === 4);
    for (const done of release) done();
    await Promise.all([...held, next]);
    expect(jobs.list()).toEqual([]);
  });

  it('describes progress in words', () => {
    const job: JobStatus = {
      id: 1, kind: 'copy', label: '', state: 'running', startedAt: 0, itemsDone: 2, itemsTotal: 9,
      bytesDone: 2 * MB, bytesTotal: 10 * MB, bytesPerSecond: MB, secondsLeft: 8,
    };
    expect(describeJob(job)).toBe('2.0 MB of 10.0 MB · 2 of 9 items · 1.0 MB/s · 8 s left');
    expect(describeJob({ ...job, state: 'paused' })).toBe('2.0 MB of 10.0 MB · 2 of 9 items · Paused');
    expect(formatTimeLeft(3900)).toBe('1 h 5 min left');
  });
});
