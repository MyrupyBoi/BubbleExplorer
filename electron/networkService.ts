import path from 'node:path';
import { NETWORK_PATH, THIS_PC_PATH, type ActionResult, type BreadcrumbItem, type FsItem } from '../shared/types';
import { callHelper, callIsolatedHelper, hasHelper } from './nativeHelper';

const NETWORK_CRUMBS: BreadcrumbItem[] = [
  { label: 'This PC', path: THIS_PC_PATH },
  { label: 'Network', path: NETWORK_PATH },
];

/** The server of `\\server` or `\\server\`, which Windows does not treat as a folder. */
export function getServerRoot(targetPath: string): string | null {
  const match = /^[\\/]{2}([^\\/?*:"<>|]+)[\\/]*$/.exec(targetPath.trim());
  return match && match[1] !== '.' ? `\\\\${match[1]}` : null;
}

/** Where a path like `\\server\share\folder` belongs, or null for other paths. */
export function getShareLocation(targetPath: string): { server: string; root: string } | null {
  const match = /^\\\\([^\\/?.]+)\\([^\\]+)/.exec(targetPath);
  return match ? { server: `\\\\${match[1]}`, root: `${match[0]}\\` } : null;
}

export function getNetworkBreadcrumbs(targetPath: string): BreadcrumbItem[] {
  const serverRoot = getServerRoot(targetPath);
  if (serverRoot) return [...NETWORK_CRUMBS, { label: serverRoot.slice(2), path: serverRoot }];
  const location = getShareLocation(targetPath);
  if (!location) return NETWORK_CRUMBS;
  const crumbs = getNetworkBreadcrumbs(location.server);
  let current = location.root;
  crumbs.push({ label: path.win32.basename(location.root), path: current });
  for (const name of targetPath.slice(location.root.length).split('\\').filter(Boolean)) {
    current = path.win32.join(current, name);
    crumbs.push({ label: name, path: current });
  }
  return crumbs;
}

const asFolder = (name: string, folderPath: string): FsItem => ({
  name,
  path: folderPath,
  kind: 'folder',
});

/** Computers Windows has found. Others can still be opened by typing `\\name`. */
export async function listComputers(): Promise<FsItem[]> {
  if (!hasHelper()) throw new Error('Browsing the network needs Windows.');
  const found = await callIsolatedHelper<Array<{ name: string; path: string }>>(
    'computers',
    {},
    { timeoutMs: 30_000 }
  );
  return found.map((computer) => asFolder(computer.name, computer.path));
}

export async function listShares(server: string): Promise<FsItem[]> {
  if (!hasHelper()) throw new Error('Browsing the network needs Windows.');
  const names = await callHelper<string[]>('shares', { server }, { timeoutMs: 60_000 });
  return names.map((name) => asFolder(name, `${server}\\${name}`));
}

/** Signs in to a server or share. Windows asks for the password. */
export async function connectShare(targetPath: string, hwnd: number): Promise<ActionResult> {
  const server = getServerRoot(targetPath);
  const location = getShareLocation(targetPath);
  const remote = server ? `${server}\\IPC$` : location?.root.replace(/\\$/, '');
  if (!remote) return { ok: false, error: 'This is not a network location.' };
  if (!hasHelper()) return { ok: false, error: 'This needs Windows.' };
  try {
    const connected = await callIsolatedHelper<boolean>('connectShare', { path: remote, hwnd });
    return { ok: connected };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
