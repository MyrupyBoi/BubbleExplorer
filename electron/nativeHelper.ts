import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import type { Socket } from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

/**
 * Talks to `bubble-helper.exe` (see `native/`), which reaches the Windows features that Electron
 * can't. Requests are JSON, so a file name can never turn into part of a command.
 *
 * Everything that uses this has to work without it: it only exists on Windows, and only in builds
 * that ran `npm run build:helper`.
 */

const EXE = 'bubble-helper.exe';
/** Node's names for common Windows errors, so callers handle both kinds the same way. */
const ERRNO_BY_WIN32: Record<number, string> = {
  2: 'ENOENT',
  3: 'ENOENT',
  5: 'EACCES',
  19: 'EROFS',
  32: 'EBUSY',
  33: 'EBUSY',
  39: 'ENOSPC',
  80: 'EEXIST',
  112: 'ENOSPC',
  183: 'EEXIST',
  1223: 'ECANCELED',
  1235: 'ECANCELED',
  // The shell's own codes for file operations.
  0x80270002: 'EACCES',
  0x80270021: 'EACCES',
  0x80270022: 'EACCES',
  0x80270027: 'EBUSY',
  0x80270028: 'EBUSY',
  0x80270032: 'ENOSPC',
};

export function errnoFor(win32: number | null | undefined): string | undefined {
  return typeof win32 === 'number' ? ERRNO_BY_WIN32[win32 >>> 0] : undefined;
}

export class HelperError extends Error {
  readonly code: string | undefined;

  constructor(
    message: string,
    /** The Windows error number, if there was one. */
    readonly win32?: number
  ) {
    super(message);
    this.name = 'HelperError';
    this.code = errnoFor(win32);
  }
}

export interface HelperCallOptions {
  signal?: AbortSignal;
  onEvent?: (event: Record<string, unknown>) => void;
  /** Lets the command be paused. Only `copyFile` supports it. */
  onPauseChange?: (listener: (paused: boolean) => void) => () => void;
  /** Gives up after this long. Leave it out for anything that waits for the user. */
  timeoutMs?: number;
}

interface PendingCall {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  onEvent?: HelperCallOptions['onEvent'];
}

interface HelperMessage {
  id: number;
  ok?: boolean;
  data?: unknown;
  error?: string;
  code?: number | null;
  event?: Record<string, unknown>;
}

let helperPath: string | null | undefined;

export function getHelperPath(): string | null {
  if (helperPath !== undefined) return helperPath;
  helperPath = null;
  if (process.platform === 'win32') {
    const resources = (process as { resourcesPath?: string }).resourcesPath;
    const candidates = [
      ...(resources ? [path.join(resources, 'native', EXE)] : []),
      // From `electron/` and from `dist-electron/electron/`.
      path.join(__dirname, '../native/bin', EXE),
      path.join(__dirname, '../../native/bin', EXE),
    ];
    helperPath = candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
  }
  return helperPath;
}

/** `BUBBLEEXPLORER_NO_HELPER=1` turns it off, to test or diagnose the app without it. */
export function hasHelper(): boolean {
  return process.env.BUBBLEEXPLORER_NO_HELPER !== '1' && getHelperPath() !== null;
}

class HelperProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;
  alive = true;

  constructor(exe: string) {
    this.child = spawn(exe, [], {
      windowsHide: true,
      stdio: 'pipe',
      // Its working folder stays locked while it runs, so that must not be a folder of the user's.
      cwd: process.env.SystemRoot ?? path.dirname(exe),
    });
    const decoder = new StringDecoder('utf8');
    let rest = '';
    this.child.stdout.on('data', (chunk: Buffer) => {
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) this.receive(line);
    });
    this.child.stderr.resume();
    this.child.stdin.on('error', () => {});
    this.child.once('error', (err) => this.fail(err));
    this.child.once('close', () => this.fail(new HelperError('The Windows helper stopped unexpectedly.')));
    this.updateRefs();
  }

  call(cmd: string, args: object, options: HelperCallOptions): Promise<unknown> {
    const id = this.nextId++;
    const { signal, timeoutMs, onEvent } = options;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new HelperError('Cancelled.', 1223));
        return;
      }
      const cancel = (): void => this.send({ cancel: id });
      const stopPausing = options.onPauseChange?.((paused) => this.send({ pause: id, paused }));
      const timer = timeoutMs
        ? setTimeout(() => {
            cancel();
            settle(() => reject(new HelperError('Windows took too long to answer.')));
          }, timeoutMs)
        : undefined;
      const settle = (finish: () => void): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        stopPausing?.();
        this.pending.delete(id);
        this.updateRefs();
        finish();
      };
      this.pending.set(id, {
        resolve: (data) => settle(() => resolve(data)),
        reject: (err) => settle(() => reject(err)),
        onEvent,
      });
      signal?.addEventListener('abort', cancel);
      this.updateRefs();
      this.send({ id, cmd, args });
    });
  }

  /** Lets the process exit once it has finished what it is doing. */
  end(): void {
    this.child.stdin.end();
  }

  private send(message: object): void {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    let message: HelperMessage;
    try {
      message = JSON.parse(line) as HelperMessage;
    } catch {
      return;
    }
    const call = this.pending.get(message.id);
    if (!call) return;
    if (message.event) call.onEvent?.(message.event);
    else if (message.ok) call.resolve(message.data);
    else call.reject(new HelperError(message.error ?? 'Windows refused.', message.code ?? undefined));
  }

  private fail(err: Error): void {
    this.alive = false;
    for (const call of [...this.pending.values()]) call.reject(err);
  }

  /** An idle helper must not keep a Node process (tests, the dev server) from exiting. */
  private updateRefs(): void {
    const change = this.pending.size > 0 ? 'ref' : 'unref';
    this.child[change]();
    for (const stream of [this.child.stdin, this.child.stdout, this.child.stderr]) {
      (stream as unknown as Partial<Socket>)[change]?.();
    }
  }
}

let shared: HelperProcess | null = null;

function requireHelper(): string {
  const exe = hasHelper() ? getHelperPath() : null;
  if (!exe) throw new HelperError('This needs the installed Windows app.');
  return exe;
}

/** Runs a quick command in the helper that stays open. */
export async function callHelper<T>(
  cmd: string,
  args: object = {},
  options: HelperCallOptions = {}
): Promise<T> {
  const exe = requireHelper();
  if (!shared?.alive) shared = new HelperProcess(exe);
  return (await shared.call(cmd, args, options)) as T;
}

/**
 * Runs a command in a helper of its own. For everything that loads other programs' shell extensions
 * or shows windows: a crash there affects nothing else, and its windows may outlive the answer.
 */
export async function callIsolatedHelper<T>(
  cmd: string,
  args: object = {},
  options: HelperCallOptions = {}
): Promise<T> {
  const helper = new HelperProcess(requireHelper());
  try {
    return (await helper.call(cmd, args, options)) as T;
  } finally {
    helper.end();
  }
}
