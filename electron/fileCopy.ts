import fs from 'node:fs/promises';
import { callHelper, hasHelper } from './nativeHelper';

/** Smaller files are copied in one go: progress within them would not be visible. */
const CHUNKED_FROM = 8 * 1024 * 1024;
const CHUNK = 1024 * 1024;

export interface CopyProgress {
  signal?: AbortSignal;
  onBytes?: (delta: number) => void;
  /** Waits while the job is paused, and throws once it is cancelled. */
  checkpoint?: () => Promise<void>;
  onPauseChange?: (listener: (paused: boolean) => void) => () => void;
}

/** Copies one file to a path that must be free. A failed copy may leave a partial file behind. */
export async function copyFileWithProgress(
  src: string,
  dest: string,
  size: number,
  progress: CopyProgress
): Promise<void> {
  let reported = 0;
  const report = (total: number): void => {
    if (total !== reported) progress.onBytes?.(total - reported);
    reported = total;
  };
  try {
    if (size < CHUNKED_FROM || (process.platform === 'win32' && !hasHelper())) {
      await fs.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
    } else if (process.platform === 'win32') {
      await callHelper(
        'copyFile',
        { from: src, to: dest },
        {
          signal: progress.signal,
          onPauseChange: progress.onPauseChange,
          onEvent: (event) => report(Number(event.bytes) || 0),
        }
      );
    } else {
      await copyInChunks(src, dest, report, progress);
    }
    report(size);
  } catch (err) {
    report(0);
    throw err;
  }
}

async function copyInChunks(
  src: string,
  dest: string,
  report: (total: number) => void,
  { signal, checkpoint }: CopyProgress
): Promise<void> {
  const source = await fs.open(src, 'r');
  try {
    const { mode } = await source.stat();
    const target = await fs.open(dest, 'wx', mode);
    try {
      const buffer = Buffer.allocUnsafe(CHUNK);
      for (let total = 0; ; ) {
        await checkpoint?.();
        signal?.throwIfAborted();
        const { bytesRead } = await source.read(buffer, 0, CHUNK);
        if (bytesRead === 0) break;
        for (let written = 0; written < bytesRead; ) {
          written += (await target.write(buffer, written, bytesRead - written)).bytesWritten;
        }
        total += bytesRead;
        report(total);
      }
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}
