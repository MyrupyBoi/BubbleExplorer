import { describe, expect, it } from 'vitest';
import { getNetworkBreadcrumbs, getServerRoot, getShareLocation } from '../electron/networkService';
import { isVirtualPath, NETWORK_PATH, THIS_PC_PATH } from '../shared/types';

describe('network paths', () => {
  it('tells servers, shares and other paths apart', () => {
    expect(getServerRoot('\\\\nas\\')).toBe('\\\\nas');
    expect(getServerRoot('//nas')).toBe('\\\\nas');
    for (const other of ['\\\\nas\\media', '\\\\?\\C:\\a', '\\\\.\\', 'C:\\', '/home', '\\\\']) {
      expect(getServerRoot(other)).toBeNull();
    }
    expect(getShareLocation('\\\\nas\\media\\films')).toEqual({
      server: '\\\\nas',
      root: '\\\\nas\\media\\',
    });
    expect(getShareLocation('\\\\?\\C:\\a')).toBeNull();
    expect(getShareLocation('C:\\a')).toBeNull();
  });

  it('builds breadcrumbs from This PC to the folder', () => {
    expect(getNetworkBreadcrumbs(NETWORK_PATH).map((crumb) => crumb.path)).toEqual([
      THIS_PC_PATH,
      NETWORK_PATH,
    ]);
    expect(getNetworkBreadcrumbs('\\\\nas\\media\\films\\new').slice(2)).toEqual([
      { label: 'nas', path: '\\\\nas' },
      { label: 'media', path: '\\\\nas\\media\\' },
      { label: 'films', path: '\\\\nas\\media\\films' },
      { label: 'new', path: '\\\\nas\\media\\films\\new' },
    ]);
  });

  it('knows the places that hold no files of their own', () => {
    expect([THIS_PC_PATH, NETWORK_PATH, '\\\\nas', '\\\\nas\\'].every(isVirtualPath)).toBe(true);
    expect(['\\\\nas\\media', 'C:\\', '/', ''].some(isVirtualPath)).toBe(false);
  });
});
