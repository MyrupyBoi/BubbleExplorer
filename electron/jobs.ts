import path from 'node:path';
import type { JobAction, JobKind, JobProblem, JobStatus } from '../shared/types';
import { callHelper, hasHelper } from './nativeHelper';
import { getErrorCode, TransferCancelledError, type ErrorDecision, type TransferContext } from './transferEngine';

const MAX_RUNNING = 3;
const PUBLISH_EVERY_MS = 150;
const SPEED_WINDOW_MS = 4000;
const IN_USE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

export interface JobSpec {
  kind: JobKind;
  label: string;
  /** The window that started it, and that shows its progress. */
  owner?: number;
}

/** The programs that have the file open, by name. Empty when Windows doesn't say. */
export async function findLockers(targetPath: string): Promise<string[]> {
  if (!hasHelper()) return [];
  try {
    const found = await callHelper<Array<{ name: string }>>(
      'lockers',
      { paths: [targetPath] },
      { timeoutMs: 4000 }
    );
    return [...new Set(found.map((item) => item.name).filter(Boolean))];
  } catch {
    return [];
  }
}

/** One long-running operation. It is also the context that the operation reports to. */
export class Job implements TransferContext {
  readonly canElevate: boolean;
  private readonly controller = new AbortController();
  private readonly startedAt = Date.now();
  private state: JobStatus['state'] = 'queued';
  private paused = false;
  private skipAll = false;
  private itemsDone = 0;
  private itemsTotal?: number;
  private bytesDone = 0;
  private bytesTotal?: number;
  private currentPath?: string;
  private problem?: JobProblem;
  private answer?: (decision: ErrorDecision) => void;
  private samples: Array<{ at: number; bytes: number }> = [];
  private readonly pauseListeners = new Set<(paused: boolean) => void>();

  constructor(
    readonly id: number,
    readonly spec: JobSpec,
    private readonly changed: () => void
  ) {
    this.canElevate = hasHelper() && (spec.kind === 'copy' || spec.kind === 'move');
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  begin(): void {
    this.state = this.paused ? 'paused' : 'running';
    this.changed();
  }

  onItem = (sourcePath: string): void => {
    this.currentPath = sourcePath;
    this.itemsDone += 1;
    this.changed();
  };

  onBytes = (delta: number): void => {
    this.bytesDone += delta;
    const now = Date.now();
    this.samples.push({ at: now, bytes: this.bytesDone });
    while (this.samples.length > 2 && now - this.samples[0].at > SPEED_WINDOW_MS) this.samples.shift();
    this.changed();
  };

  onTotals = (items: number, bytes: number): void => {
    this.itemsTotal = items;
    this.bytesTotal = bytes;
    this.changed();
  };

  /** Resolves at once unless the job is paused. */
  checkpoint = async (): Promise<void> => {
    while (this.paused && !this.signal.aborted) {
      await new Promise<void>((resolve) => {
        const stop = this.onPauseChange(() => {
          stop();
          resolve();
        });
      });
    }
    if (this.signal.aborted) throw new TransferCancelledError();
  };

  onPauseChange = (listener: (paused: boolean) => void): (() => void) => {
    this.pauseListeners.add(listener);
    return () => this.pauseListeners.delete(listener);
  };

  onError = async (failure: { path: string; error: unknown }): Promise<ErrorDecision> => {
    if (this.skipAll) return 'skip';
    const code = getErrorCode(failure.error);
    const lockers = code && IN_USE_CODES.has(code) ? await findLockers(failure.path) : [];
    if (this.signal.aborted) return 'abort';
    const isDenied = code === 'EACCES' || code === 'EPERM';
    return new Promise((resolve) => {
      this.answer = resolve;
      this.problem = {
        path: failure.path,
        message: describeProblem(failure.error, lockers),
        lockers,
        canElevate: this.canElevate && isDenied && lockers.length === 0,
      };
      this.state = 'waiting';
      this.changed();
    });
  };

  control(action: JobAction): void {
    switch (action) {
      case 'cancel':
        this.controller.abort();
        this.setPaused(false);
        this.decide('abort');
        break;
      case 'pause':
        this.setPaused(true);
        break;
      case 'resume':
        this.setPaused(false);
        break;
      case 'skipAll':
        this.skipAll = this.problem !== undefined;
        this.decide('skip');
        break;
      default:
        if (action === 'elevate' && !this.problem?.canElevate) return;
        this.decide(action);
    }
  }

  private decide(decision: ErrorDecision): void {
    const { answer } = this;
    if (!answer) return;
    this.answer = undefined;
    this.problem = undefined;
    this.state = this.paused ? 'paused' : 'running';
    this.samples = [];
    answer(decision);
    this.changed();
  }

  private setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    this.samples = [];
    if (this.state === 'running' || this.state === 'paused') this.state = paused ? 'paused' : 'running';
    for (const listener of [...this.pauseListeners]) listener(paused);
    this.changed();
  }

  status(): JobStatus {
    const [first] = this.samples;
    const last = this.samples.at(-1);
    const elapsed = first && last ? Math.max(Date.now() - first.at, 1) : 0;
    const bytesPerSecond =
      this.state === 'running' && first && last && elapsed > 300
        ? Math.max(0, ((last.bytes - first.bytes) * 1000) / elapsed)
        : 0;
    const bytesLeft = this.bytesTotal === undefined ? undefined : this.bytesTotal - this.bytesDone;
    return {
      id: this.id,
      kind: this.spec.kind,
      label: this.spec.label,
      state: this.state,
      startedAt: this.startedAt,
      itemsDone: this.itemsDone,
      bytesDone: this.bytesDone,
      bytesPerSecond,
      ...(this.itemsTotal === undefined ? {} : { itemsTotal: this.itemsTotal }),
      ...(this.bytesTotal === undefined ? {} : { bytesTotal: this.bytesTotal }),
      ...(this.currentPath ? { currentPath: this.currentPath } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
      ...(bytesLeft !== undefined && bytesLeft > 0 && bytesPerSecond > 0
        ? { secondsLeft: Math.ceil(bytesLeft / bytesPerSecond) }
        : {}),
    };
  }
}

function describeProblem(error: unknown, lockers: string[]): string {
  const code = getErrorCode(error);
  if (lockers.length > 0) return `It is open in ${lockers.join(', ')}.`;
  if (code === 'EBUSY') return 'It is in use by another program.';
  if (code === 'EACCES' || code === 'EPERM') return 'You don’t have permission to do this.';
  if (code === 'ENOSPC') return 'There is not enough free space.';
  if (code === 'ENOENT') return 'It no longer exists.';
  return error instanceof Error ? error.message : 'It could not be finished.';
}

export class JobManager {
  private readonly active = new Map<number, Job>();
  private readonly waiting: Array<() => void> = [];
  private readonly listeners = new Set<() => void>();
  private running = 0;
  private nextId = 1;
  private timer?: NodeJS.Timeout;

  /** Runs `work` once there is room, and keeps its status available until it ends. */
  async run<T>(spec: JobSpec, work: (job: Job) => Promise<T>): Promise<T> {
    const job = new Job(this.nextId++, spec, () => this.publishSoon());
    this.active.set(job.id, job);
    try {
      if (this.running >= MAX_RUNNING) {
        await new Promise<void>((resolve) => {
          this.waiting.push(resolve);
          // A cancelled job must not wait for its turn to say so.
          job.signal.addEventListener(
            'abort',
            () => {
              const index = this.waiting.indexOf(resolve);
              if (index >= 0) this.waiting.splice(index, 1);
              resolve();
            },
            { once: true }
          );
        });
      }
      this.running += 1;
      job.begin();
      try {
        return await work(job);
      } finally {
        this.running -= 1;
        this.waiting.shift()?.();
      }
    } finally {
      this.active.delete(job.id);
      this.publishSoon();
    }
  }

  control(id: number, action: JobAction, owner?: number): void {
    const job = this.active.get(id);
    if (job && (owner === undefined || job.spec.owner === owner)) job.control(action);
  }

  list(owner?: number): JobStatus[] {
    return [...this.active.values()]
      .filter((job) => owner === undefined || job.spec.owner === owner)
      .map((job) => job.status());
  }

  /** Cancels the window's jobs and waits until their files are in order. */
  async cancelAll(owner: number, limitMs = 8000): Promise<void> {
    for (const { id } of this.list(owner)) this.control(id, 'cancel');
    const end = Date.now() + limitMs;
    while (this.list(owner).length > 0 && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private publishSoon(): void {
    if (this.timer || this.listeners.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const listener of this.listeners) listener();
    }, PUBLISH_EVERY_MS);
    this.timer.unref?.();
  }
}

export const jobs = new JobManager();

export function describeItems(paths: string[]): string {
  const [first] = paths;
  return paths.length === 1 ? `“${path.basename(first) || first}”` : `${paths.length} items`;
}
