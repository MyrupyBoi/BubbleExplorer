// Builds native/bin/bubble-helper.exe. Needs Rust; elsewhere than Windows also the
// x86_64-pc-windows-gnu target and mingw-w64. The app runs without the helper, with fewer features.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const crate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../native');
const target =
  process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : 'x86_64-pc-windows-gnu';
const result = spawnSync('cargo', ['build', '--release', '--locked', '--target', target], {
  cwd: crate,
  stdio: 'inherit',
  // Links the C runtime in, so the helper needs nothing installed.
  env: { ...process.env, RUSTFLAGS: '-C target-feature=+crt-static' },
});
if (result.status !== 0) {
  console.error('Could not build the Windows helper. Is Rust installed (https://rustup.rs)?');
  process.exit(result.status ?? 1);
}
const bin = path.join(crate, 'bin');
fs.mkdirSync(bin, { recursive: true });
fs.copyFileSync(
  path.join(crate, 'target', target, 'release', 'bubble-helper.exe'),
  path.join(bin, 'bubble-helper.exe')
);
console.log(`Built ${path.relative(process.cwd(), path.join(bin, 'bubble-helper.exe'))}`);
