import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FileManagerService,
  MANAGED_ROOTS,
  MANUAL_RESTORE_FILE,
  buildRegistryPlan,
  type RegistryAccess,
} from '../electron/fileManagerService';
import {
  decodeRegFile,
  encodeRegFile,
  formatRegFile,
  parseRegFile,
  readRegString,
  regString,
  type RegSnapshot,
} from '../electron/regFile';

const CLASSES = 'HKEY_CURRENT_USER\\Software\\Classes';
const EXE = 'C:\\Users\\Zoë & Co\\AppData\\Local\\Programs\\BubbleExplorer\\BubbleExplorer.exe';

/** Applies `.reg` text the way `reg.exe import` does. */
class FakeRegistry implements RegistryAccess {
  readonly keys: RegSnapshot = new Map();
  failNextImport = false;
  dropWrites = false;
  imports = 0;

  constructor() {
    this.addKey(CLASSES);
  }

  addKey(key: string): void {
    const parts = key.split('\\');
    for (let i = 1; i <= parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join('\\');
      if (!this.keys.has(ancestor.toLowerCase())) {
        this.keys.set(ancestor.toLowerCase(), { path: ancestor, values: new Map() });
      }
    }
  }

  apply(text: string): void {
    for (const match of text.matchAll(/^\[-(.+)\]$/gm)) {
      const lower = match[1].toLowerCase();
      for (const key of [...this.keys.keys()]) {
        if (key === lower || key.startsWith(`${lower}\\`)) this.keys.delete(key);
      }
    }
    for (const { path: key, values } of parseRegFile(text).values()) {
      this.addKey(key);
      for (const [name, data] of values) {
        if (data === '-') this.keys.get(key.toLowerCase())!.values.delete(name);
        else this.keys.get(key.toLowerCase())!.values.set(name, data);
      }
    }
  }

  dump(): string {
    return [...this.keys.values()]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((k) => `[${k.path}] ${JSON.stringify([...k.values].sort())}`)
      .join('\n');
  }

  read = async (roots: string[]): Promise<RegSnapshot> => {
    const inRoots = [...this.keys].filter(([key]) =>
      roots.some((r) => key === r.toLowerCase() || key.startsWith(`${r.toLowerCase()}\\`))
    );
    // Go through the text format, as the real thing does.
    const text = inRoots
      .map(([, k]) => [`[${k.path}]`, ...[...k.values].map(([n, d]) => `${n ? regString(n) : '@'}=${d}`), ''].join('\r\n'))
      .join('\r\n');
    return parseRegFile(text);
  };

  keyExists = async (key: string): Promise<boolean> => this.keys.has(key.toLowerCase());

  importText = async (text: string): Promise<void> => {
    this.imports += 1;
    if (this.failNextImport) {
      this.failNextImport = false;
      // Fail partway through, as an interrupted import would.
      this.apply(text.split('\r\n\r\n').slice(0, 3).join('\r\n\r\n'));
      throw new Error('blocked');
    }
    if (!this.dropWrites) this.apply(text);
  };
}

describe('.reg files', () => {
  it('round-trip strings, binary data, deletions and encodings', () => {
    const text = formatRegFile(
      [
        { key: `${CLASSES}\\A`, name: '', data: regString(`"${EXE}" "%1"`) },
        { key: `${CLASSES}\\A`, name: 'Odd "name"\\x', data: 'dword:0000000a' },
        { key: `${CLASSES}\\A`, name: 'Gone', data: null },
      ],
      [`${CLASSES}\\B`]
    );
    const decoded = decodeRegFile(encodeRegFile(text));
    const values = parseRegFile(decoded).get(`${CLASSES}\\A`.toLowerCase())!.values;
    expect(readRegString(values.get(''))).toBe(`"${EXE}" "%1"`);
    expect(values.get('Odd "name"\\x')).toBe('dword:0000000a');
    expect(values.get('Gone')).toBe('-');
    expect(text).toContain(`[-${CLASSES}\\B]`);
  });

  it('joins continued binary lines and multi-line strings', () => {
    const text =
      '[HKEY_CURRENT_USER\\X]\r\n"a"=hex(2):25,00,\\\r\n  53,00,00,00\r\n"b"="one\r\ntwo"\r\n"c"="3"\r\n';
    const values = parseRegFile(text).get('hkey_current_user\\x')!.values;
    expect(values.get('a')).toBe('hex(2):25,00,53,00,00,00');
    expect(readRegString(values.get('b'))).toBe('one\r\ntwo');
    expect(readRegString(values.get('c'))).toBe('3');
  });
});

describe('default file manager setting', () => {
  let registry: FakeRegistry;
  let dataDir: string;
  let service: FileManagerService;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bubble-fm-'));
    registry = new FakeRegistry();
    service = new FileManagerService(EXE, dataDir, registry);
  });
  afterEach(() => fs.rm(dataDir, { recursive: true, force: true }));

  const state = async (): Promise<string> => (await service.status()).state;

  it('only ever writes below HKCU\\Software\\Classes, and never to Folder', () => {
    for (const { key } of buildRegistryPlan(EXE)) {
      expect(MANAGED_ROOTS.some((root) => key.startsWith(root)), key).toBe(true);
      expect(key.startsWith(`${CLASSES}\\`)).toBe(true);
      expect(key.startsWith(`${CLASSES}\\Folder`)).toBe(false);
    }
  });

  it('is off until turned on, and turning it off leaves a clean registry untouched', async () => {
    const before = registry.dump();
    expect(await state()).toBe('off');
    expect(registry.imports).toBe(0);
    expect(await service.enable()).toEqual({ ok: true });
    expect(await state()).toBe('on');
    expect(await service.disable()).toEqual({ ok: true });
    expect(registry.dump()).toBe(before);
    expect(await fs.readdir(dataDir)).toEqual([]);
  });

  it('restores another program’s settings exactly', async () => {
    registry.apply(
      formatRegFile([
        { key: `${CLASSES}\\Directory\\shell`, name: '', data: regString('OtherManager') },
        { key: `${CLASSES}\\Directory\\shell\\OtherManager\\command`, name: '', data: regString('"C:\\o.exe" "%1"') },
        { key: `${CLASSES}\\Drive\\shell`, name: '', data: 'hex(2):6f,00,70,00,00,00' },
        { key: MANAGED_ROOTS[2], name: 'x', data: 'dword:00000001' },
      ])
    );
    const before = registry.dump();
    await service.enable();
    await service.enable(); // Turning it on twice must not record our own values as the originals.
    expect((await service.disable()).ok).toBe(true);
    expect(registry.dump()).toBe(before);
  });

  it('keeps changes other programs made while it was on', async () => {
    await service.enable();
    const extra = formatRegFile([
      { key: `${CLASSES}\\Directory\\shell\\git_shell`, name: '', data: regString('Git Bash Here') },
      { key: `${CLASSES}\\Drive\\shell`, name: '', data: regString('NewManager') },
    ]);
    registry.apply(extra);
    expect((await service.disable()).ok).toBe(true);
    const dump = registry.dump();
    expect(dump).toContain('git_shell');
    expect(dump).toContain('NewManager');
    expect(dump).not.toMatch(/BubbleExplorer/i);
  });

  it('detects a moved installation and repairs it without losing the original values', async () => {
    registry.apply(
      formatRegFile([{ key: `${CLASSES}\\Directory\\shell`, name: '', data: regString('none') }])
    );
    const before = registry.dump();
    const old = new FileManagerService('D:\\old\\BubbleExplorer.exe', dataDir, registry);
    await old.enable();
    expect(await state()).toBe('needsRepair');
    expect((await service.enable()).ok).toBe(true);
    expect(await state()).toBe('on');
    await service.disable();
    expect(registry.dump()).toBe(before);
  });

  it('still cleans up when the backup file is missing', async () => {
    const before = registry.dump();
    await service.enable();
    await fs.rm(dataDir, { recursive: true });
    expect((await service.disable()).ok).toBe(true);
    expect(registry.dump()).toBe(before);
  });

  it('rolls back when Windows refuses or silently drops the change', async () => {
    const before = registry.dump();
    registry.failNextImport = true;
    expect((await service.enable()).ok).toBe(false);
    expect(registry.dump()).toBe(before);

    registry.dropWrites = true;
    const dropped = await service.enable();
    expect(dropped.ok).toBe(false);
    expect(dropped.error).toContain('did not keep');
  });

  it('writes a restore file that works without the app', async () => {
    registry.apply(
      formatRegFile([{ key: `${CLASSES}\\Drive\\shell`, name: '', data: regString('Other') }])
    );
    await service.enable();
    registry.apply(decodeRegFile(await fs.readFile(path.join(dataDir, MANUAL_RESTORE_FILE))));
    expect(await state()).toBe('off');
    const dump = registry.dump();
    expect(dump).not.toMatch(/BubbleExplorer/i);
    expect(dump).toContain('Other');
    expect(dump).not.toMatch(/shell\\open\]/);
  });

  it('ships a generic restore file that only touches our own entries', async () => {
    const text = decodeRegFile(
      await fs.readFile(path.join(__dirname, '../build/restore-file-explorer.reg'))
    );
    await service.enable();
    registry.apply(text);
    expect(await state()).toBe('off');
    expect(registry.dump()).not.toMatch(/BubbleExplorer/i);
    for (const match of text.matchAll(/^\[-?(.+)\]$/gm)) {
      expect(MANAGED_ROOTS.some((root) => match[1].startsWith(root)), match[1]).toBe(true);
    }
  });
});
