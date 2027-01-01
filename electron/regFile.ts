/**
 * Reads and writes the `.reg` text format. `reg.exe export` output doesn't depend on the Windows
 * display language, unlike `reg.exe query`, and the same text works as a manual restore file.
 */

/** Value name to raw data, as written after `=`. The default value has the name `''`. */
export type RegValues = Map<string, string>;

export interface RegKey {
  /** Key path with the capitalization found in the registry. */
  path: string;
  values: RegValues;
}

/** Registry keys by lower-cased path, because the registry ignores case. */
export type RegSnapshot = Map<string, RegKey>;

export interface RegChange {
  key: string;
  name: string;
  /** Raw data, or `null` to delete the value. */
  data: string | null;
}

const HEADER = 'Windows Registry Editor Version 5.00';

const escapeString = (text: string): string => text.replace(/[\\"]/g, '\\$&');
const unescapeString = (text: string): string => text.replace(/\\(["\\])/g, '$1');

/** Raw data for a plain string value (REG_SZ). */
export function regString(text: string): string {
  return `"${escapeString(text)}"`;
}

/** The text of a REG_SZ value, or `null` for any other type. */
export function readRegString(data: string | undefined): string | null {
  const match = data === undefined ? null : /^"([\s\S]*)"$/.exec(data);
  return match ? unescapeString(match[1]) : null;
}

export function parseRegFile(text: string): RegSnapshot {
  const snapshot: RegSnapshot = new Map();
  let current: RegKey | null = null;
  // Binary data continues on the next line after a trailing backslash.
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/,\\\r?\n\s*/g, ',')
    .split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const keyMatch = /^\[([^-].*)\]$/.exec(line);
    if (keyMatch) {
      current = { path: keyMatch[1], values: new Map() };
      snapshot.set(keyMatch[1].toLowerCase(), current);
      continue;
    }
    const valueMatch = /^(?:@|"((?:[^"\\]|\\.)*)")=([\s\S]*)$/.exec(line);
    if (!current || !valueMatch) continue;
    let data = valueMatch[2];
    // A string may itself contain line breaks.
    while (data.startsWith('"') && !/^"(?:[^"\\]|\\.)*"$/s.test(data) && i + 1 < lines.length) {
      i += 1;
      data += `\r\n${lines[i]}`;
    }
    current.values.set(unescapeString(valueMatch[1] ?? ''), data);
  }
  return snapshot;
}

/** Writes changes as `.reg` text. Deleted keys go last and are removed with everything in them. */
export function formatRegFile(changes: RegChange[], deletedKeys: string[] = []): string {
  const byKey = new Map<string, string[]>();
  for (const { key, name, data } of changes) {
    const lines = byKey.get(key) ?? [];
    lines.push(`${name === '' ? '@' : `"${escapeString(name)}"`}=${data ?? '-'}`);
    byKey.set(key, lines);
  }
  const blocks = [HEADER, ''];
  for (const [key, lines] of byKey) blocks.push(`[${key}]`, ...lines, '');
  for (const key of deletedKeys) blocks.push(`[-${key}]`, '');
  return blocks.join('\r\n');
}

/** `reg.exe import` needs UTF-16 to read anything beyond the local code page. */
export function encodeRegFile(text: string): Buffer {
  return Buffer.from(`\uFEFF${text}`, 'utf16le');
}

export function decodeRegFile(bytes: Buffer): string {
  const isUtf16 = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
  return bytes.toString(isUtf16 ? 'utf16le' : 'utf8');
}

export function getRegValue(snapshot: RegSnapshot, key: string, name: string): string | undefined {
  return snapshot.get(key.toLowerCase())?.values.get(name);
}
