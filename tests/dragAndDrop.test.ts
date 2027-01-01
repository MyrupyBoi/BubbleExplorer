import { afterEach, describe, expect, it, vi } from 'vitest';
import { THIS_PC_PATH } from '../shared/types';
import { acceptDrag, getDropMode, readDrop } from '../src/utils/dragAndDrop';
import { BUBBLE_DRAG_MIME, setActiveInternalDragPaths } from '../src/utils/sortAndFilter';

const none = { ctrlKey: false, shiftKey: false, metaKey: false };

interface FakeDrag {
  types: string[];
  data?: string;
  files?: Array<{ name: string; path?: string }>;
  effectAllowed?: string;
  keys?: Partial<typeof none>;
}

function drag({ types, data = '', files = [], effectAllowed = 'all', keys = {} }: FakeDrag) {
  const event = {
    ...none,
    ...keys,
    dataTransfer: { types, files, effectAllowed, dropEffect: '', getData: () => data },
    preventDefault: vi.fn(),
  };
  return event as unknown as React.DragEvent & { dataTransfer: { dropEffect: string } };
}

describe('getDropMode', () => {
  it('moves within a drive or share and copies between them', () => {
    expect(getDropMode(['C:\\a\\x'], 'c:\\b', none)).toBe('move');
    expect(getDropMode(['C:\\a\\x'], 'D:\\b', none)).toBe('copy');
    expect(getDropMode(['C:\\a', 'D:\\b'], 'C:\\c', none)).toBe('copy');
    expect(getDropMode(['\\\\nas\\media\\x'], '\\\\NAS\\Media\\y', none)).toBe('move');
    expect(getDropMode(['\\\\nas\\media\\x'], '\\\\nas\\backup', none)).toBe('copy');
    expect(getDropMode(['\\\\?\\C:\\a'], 'C:\\b', none)).toBe('move');
    expect(getDropMode(['/home/a'], '/tmp', none)).toBe('move');
  });

  it('lets Ctrl force a copy and Shift force a move', () => {
    expect(getDropMode(['C:\\a'], 'C:\\b', { ...none, ctrlKey: true })).toBe('copy');
    expect(getDropMode(['C:\\a'], 'D:\\b', { ...none, shiftKey: true })).toBe('move');
  });
});

describe('dropping', () => {
  afterEach(() => {
    setActiveInternalDragPaths([]);
    vi.unstubAllGlobals();
  });

  it('refuses This PC, unknown data, and a folder into itself', () => {
    expect(acceptDrag(THIS_PC_PATH, drag({ types: ['Files'] }))).toBe(false);
    expect(acceptDrag('C:\\a', drag({ types: ['text/plain'] }))).toBe(false);
    setActiveInternalDragPaths(['C:\\a']);
    expect(acceptDrag('C:\\a\\b', drag({ types: ['Files'] }))).toBe(false);
  });

  it('never asks for an effect that the source does not allow', () => {
    setActiveInternalDragPaths(['C:\\a']);
    const native = drag({ types: ['Files'], effectAllowed: 'copyLink' });
    expect(acceptDrag('C:\\b', native)).toBe(true);
    expect(native.dataTransfer.dropEffect).toBe('copy');
  });

  it('reads files from other programs, and keeps contents that are not on disk', () => {
    vi.stubGlobal('window', {
      bubbleApi: { getPathForFile: (file: { path?: string }) => file.path ?? '' },
    });
    const files = [{ name: 'a', path: 'D:\\in\\a' }, { name: 'web.png' }];
    const shared = { types: ['Files'], files };
    expect(readDrop('D:\\out', drag({ ...shared, effectAllowed: 'copy' }))).toEqual({
      paths: ['D:\\in\\a'],
      contents: [files[1]],
      mode: 'copy',
    });
    expect(readDrop('D:\\out', drag({ ...shared, effectAllowed: 'copyMove' }))?.mode).toBe('move');
    // Our own system drag only allows copying, but still moves within a drive.
    setActiveInternalDragPaths(['D:\\in\\a']);
    const own = drag({ types: ['Files'], files: files.slice(0, 1), effectAllowed: 'copyLink' });
    expect(readDrop('D:\\out', own)?.mode).toBe('move');
  });

  it('reads the browser form of an internal drag', () => {
    const own = drag({ types: [BUBBLE_DRAG_MIME], data: '["/a/x"]', effectAllowed: 'copyMove' });
    expect(readDrop('/b', own)).toEqual({ paths: ['/a/x'], contents: [], mode: 'move' });
    expect(readDrop('/a/x/y', own)).toBeNull();
  });
});
