import { spawn } from 'node:child_process';
import path from 'node:path';

const MAX_ROWS = 5000;

/** Answers with one file URL per line. Fails where Windows Search is turned off or missing. */
const SCRIPT = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$c = New-Object -ComObject ADODB.Connection
$c.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
$r = $c.Execute($env:BUBBLEEXPLORER_QUERY)
while (-not $r.EOF) { $r.Fields.Item(0).Value; $r.MoveNext() }`;

/** Finds names in the Windows Search index. Wildcards work as in the app's own search. */
export function buildIndexQuery(root: string, query: string): string {
  const pattern = query
    .replace(/[%_[]/g, '[$&]')
    .replace(/\*/g, '%')
    .replace(/\?/g, '_');
  const like = /[*?]/.test(query) ? pattern : `%${pattern}%`;
  const quote = (text: string): string => `'${text.replaceAll("'", "''")}'`;
  const scope = `file:${root.replaceAll('\\', '/')}`;
  return (
    `SELECT TOP ${MAX_ROWS} System.ItemUrl FROM SystemIndex ` +
    `WHERE SCOPE=${quote(scope)} AND System.FileName LIKE ${quote(like)}`
  );
}

/** Turns `file:C:/a/b.txt` into `C:\a\b.txt`, or null for entries that are not files. */
export function pathFromIndexUrl(url: string): string | null {
  const match = /^file:\/*([a-z]:\/.*)$/i.exec(url.trim());
  return match ? path.win32.normalize(match[1]) : null;
}

/** Paths the Windows index knows, which may be out of date. Empty without an index. */
export function searchWindowsIndex(
  root: string,
  query: string,
  signal?: AbortSignal
): Promise<string[]> {
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(root)) return Promise.resolve([]);
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
      windowsHide: true,
      signal,
      timeout: 15_000,
      env: { ...process.env, BUBBLEEXPLORER_QUERY: buildIndexQuery(root, query) },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const output: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.once('error', () => resolve([]));
    child.once('close', () => {
      const lines = Buffer.concat(output).toString('utf8').split(/\r?\n/);
      resolve(lines.map(pathFromIndexUrl).filter((found) => found !== null));
    });
  });
}
