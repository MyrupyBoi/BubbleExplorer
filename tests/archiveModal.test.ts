import { describe, expect, it } from 'vitest';
import { listArchiveFolder } from '../src/components/ArchiveModal';

describe('listArchiveFolder', () => {
  const entries = [
    { path: 'readme.txt', sizeBytes: 3, isDirectory: false },
    { path: 'docs/a/one.txt', sizeBytes: 10, isDirectory: false },
    { path: 'docs\\a\\two.txt', sizeBytes: 5, isDirectory: false },
    { path: './docs/file10.txt', sizeBytes: 1, isDirectory: false },
    { path: 'docs/file9.txt', sizeBytes: 1, isDirectory: false },
    { path: 'docs2/', sizeBytes: 0, isDirectory: true },
  ];
  const names = (folder: string) => listArchiveFolder(entries, folder).map((row) => row.name);

  it('derives folders that the archive does not list, with their total size', () => {
    expect(names('')).toEqual(['docs', 'docs2', 'readme.txt']);
    expect(listArchiveFolder(entries, '')[0]).toMatchObject({ isDirectory: true, sizeBytes: 17 });
  });

  it('shows what is directly inside a folder, in natural order', () => {
    expect(names('docs')).toEqual(['a', 'file9.txt', 'file10.txt']);
    expect(names('docs/a')).toEqual(['one.txt', 'two.txt']);
    expect(names('docs2')).toEqual([]);
  });
});
