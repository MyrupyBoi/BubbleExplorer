import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { itemFromRow } from '../electron/directoryReader';
import { buildIndexQuery, pathFromIndexUrl } from '../electron/windowsIndex';

describe('itemFromRow', () => {
  const item = (name: string, attributes: number, tag = 0) =>
    itemFromRow('dir', [name, attributes, 7, 1000, 500, tag]);

  it('reads Windows attributes', () => {
    expect(item('desktop.ini', 0x2 | 0x4)).toEqual({
      name: 'desktop.ini',
      path: path.join('dir', 'desktop.ini'),
      kind: 'file',
      extension: 'ini',
      sizeBytes: 7,
      modifiedMs: 1000,
      createdMs: 500,
      isHidden: true,
      isReadOnly: false,
      isSymlink: false,
    });
    expect(item('AppData', 0x10 | 0x2)).toMatchObject({ kind: 'folder', isHidden: true });
    expect(item('.git', 0x10)).toMatchObject({ isHidden: true });
    expect(item('notes.txt', 0x20 | 0x1)).toMatchObject({ isHidden: false, isReadOnly: true });
    // Windows sets this on folders with their own icon.
    expect(item('Documents', 0x10 | 0x1).isReadOnly).toBeUndefined();
  });

  it('tells links from other reparse points', () => {
    expect(item('link', 0x410, 0xa000000c).isSymlink).toBe(true);
    expect(item('junction', 0x410, 0xa0000003).isSymlink).toBe(true);
    expect(item('OneDrive', 0x410, 0x9000601a).isSymlink).toBe(false);
  });

  it('reads the status of cloud files', () => {
    expect(item('a', 0x400 | 0x400000 | 0x1000, 0x9000601a).cloudStatus).toBe('online');
    expect(item('b', 0x400, 0x9000601a).cloudStatus).toBe('local');
    expect(item('c', 0x400 | 0x80000, 0x9000601a).cloudStatus).toBe('pinned');
    expect(item('d', 0x20).cloudStatus).toBeUndefined();
  });
});

describe('Windows Search index', () => {
  it('escapes the query', () => {
    expect(buildIndexQuery("C:\\it's", '50%_[x')).toContain(
      "SCOPE='file:C:/it''s' AND System.FileName LIKE '%50[%][_][[]x%'"
    );
    expect(buildIndexQuery('C:\\', "*.t?t' OR 1=1")).toContain("LIKE '%.t_t'' OR 1=1'");
  });

  it('accepts only files', () => {
    expect(pathFromIndexUrl('file:C:/Users/me/a b.txt\r')).toBe('C:\\Users\\me\\a b.txt');
    expect(pathFromIndexUrl('mapi15://{S-1-5}/inbox')).toBeNull();
    expect(pathFromIndexUrl('')).toBeNull();
  });
});
