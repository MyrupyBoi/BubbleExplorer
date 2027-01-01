import { describe, expect, it } from 'vitest';
import { validateEntryNameClient } from '../src/components/FileDialogs';

describe('validateEntryNameClient', () => {
  it('accepts valid filenames and folder names', () => {
    expect(validateEntryNameClient('notes.md')).toBeNull();
    expect(validateEntryNameClient('My Project (v2)')).toBeNull();
    expect(validateEntryNameClient('.gitignore')).toBeNull();
    expect(validateEntryNameClient('archive.tar.gz')).toBeNull();
    expect(validateEntryNameClient('a'.repeat(255))).toBeNull();
  });

  it('rejects empty and whitespace-only names', () => {
    expect(validateEntryNameClient('')).toBe('Name cannot be empty.');
    expect(validateEntryNameClient('   ')).toBe('Name cannot be empty.');
  });

  it('rejects control characters and forbidden Windows characters', () => {
    expect(validateEntryNameClient('bad\u0000name.txt')).toBe(
      'Name cannot contain control characters.'
    );
    expect(validateEntryNameClient('report\nfinal.txt')).toBe(
      'Name cannot contain control characters.'
    );
    for (const ch of ['<', '>', ':', '"', '/', '\\', '|', '?', '*']) {
      expect(validateEntryNameClient(`file${ch}name.txt`)).toBe(
        'Name cannot contain < > : " / \\ | ? *'
      );
    }
  });

  it('rejects dot traversal names, trailing dots/spaces, and >255 chars', () => {
    expect(validateEntryNameClient('.')).toBe('Name cannot be "." or "..".');
    expect(validateEntryNameClient('..')).toBe('Name cannot be "." or "..".');
    expect(validateEntryNameClient('trailing.')).toBe('Name cannot end with a dot or space.');
    expect(validateEntryNameClient('trailing ')).toBe('Name cannot end with a dot or space.');
    expect(validateEntryNameClient('a'.repeat(256))).toBe('Name must be 255 characters or fewer.');
  });

  it('rejects reserved Windows device names regardless of case or extension', () => {
    for (const reserved of ['CON', 'con', 'prn.txt', 'AUX.md', 'nul', 'COM1', 'lpt9.log']) {
      expect(validateEntryNameClient(reserved)).toContain('reserved Windows device name');
    }
    expect(validateEntryNameClient('console.ts')).toBeNull();
    expect(validateEntryNameClient('com10.txt')).toBeNull();
  });
});
