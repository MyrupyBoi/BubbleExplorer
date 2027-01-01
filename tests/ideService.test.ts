import { describe, expect, it } from 'vitest';
import { buildLaunchArgs, quoteShellArg } from '../electron/ideService';

describe('ideService helpers', () => {
  it('substitutes {path} inside argsTemplate', () => {
    expect(buildLaunchArgs(['-d', '{path}'], 'D:\\My Projects\\App')).toEqual([
      '-d',
      'D:\\My Projects\\App',
    ]);
    expect(buildLaunchArgs(['--folder={path}', '--reuse-window'], 'C:\\Code')).toEqual([
      '--folder=C:\\Code',
      '--reuse-window',
    ]);
  });

  it('appends targetPath when {path} placeholder is missing or empty', () => {
    expect(buildLaunchArgs(['--new-window'], 'D:\\Repo')).toEqual(['--new-window', 'D:\\Repo']);
    expect(buildLaunchArgs([], 'D:\\Repo')).toEqual(['D:\\Repo']);
  });

  it('quotes shell args containing spaces or cmd metacharacters', () => {
    expect(quoteShellArg('D:\\Projects\\Simple')).toBe('D:\\Projects\\Simple');
    expect(quoteShellArg('D:\\My Projects\\App')).toBe('"D:\\My Projects\\App"');
    expect(quoteShellArg('C:\\Program Files\\VS Code\\Code.exe')).toBe(
      '"C:\\Program Files\\VS Code\\Code.exe"'
    );
    expect(quoteShellArg('folder&name')).toBe('"folder&name"');
  });
});
