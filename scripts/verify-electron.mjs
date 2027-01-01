// End-to-end checks that need the real Electron app: launch paths, single instance, windows.
//   npm run build && node scripts/verify-electron.mjs [path to a packaged executable]
// Everything runs in a temporary folder with its own settings.
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packagedExe = process.argv[2] ? path.resolve(process.argv[2]) : null;
const exe = packagedExe ?? createRequire(import.meta.url)('electron');
const baseArgs = [
  ...(packagedExe ? [] : [root]),
  ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
];
const onWindows = process.platform === 'win32';

const sandbox = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), 'bubble electron ü-'))
);
const userData = path.join(sandbox, 'user-data');
const env = { ...process.env, BUBBLEEXPLORER_USER_DATA: userData };
delete env.VITE_DEV_SERVER_URL;
delete env.ELECTRON_RUN_AS_NODE;

const makeDir = (...parts) => {
  const dir = path.join(sandbox, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const first = makeDir("first & 100% (it's)");
fs.writeFileSync(path.join(first, 'aaa.txt'), 'a');
fs.writeFileSync(path.join(first, 'focus me.txt'), 'b');
const second = makeDir('second 日本語');
const many = ['m1', 'm2', 'm3', 'm4'].map((n) => makeDir('many', n));

const start = (args) =>
  electron.launch({ executablePath: exe, args: [...baseArgs, ...args], env, timeout: 45_000 });

/** Starts another process the way Windows would, and waits for it to hand over and exit. */
function launchAgain(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [...baseArgs, ...args], { env, stdio: 'ignore', windowsVerbatimArguments: false });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`A second instance did not exit: ${args}`));
    }, 20_000);
    child.once('error', reject);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, what, timeout = 10_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await check();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${what}. Last: ${last}`);
}

const tabTitles = (page) => page.locator('.tab-title').allTextContents();
const activeTab = (page) => page.locator('[role="tab"][aria-selected="true"]').first().innerText();

const results = [];
async function check(name, run) {
  const began = Date.now();
  await run();
  results.push(name);
  console.log(`PASS  ${name} (${Date.now() - began} ms)`);
}

let app;
try {
  await check('a normal launch starts at This PC', async () => {
    app = await start([]);
    const page = await app.firstWindow();
    await until(async () => (await tabTitles(page)).join() === 'This PC', 'the This PC tab');
  });

  await check('a folder opened while running gets its own tab and is focused', async () => {
    const page = await app.firstWindow();
    await launchAgain(first);
    await until(async () => (await tabTitles(page)).join('|') === `This PC|${path.basename(first)}`, 'the new tab');
    assert.match(await activeTab(page), /first & 100%/);
    await until(() => page.getByText('focus me.txt').count(), 'the folder contents');
  });

  await check('a file opens its parent folder with the file focused', async () => {
    const page = await app.firstWindow();
    await launchAgain(path.join(first, 'focus me.txt'));
    await until(async () => (await tabTitles(page)).length === 3, 'a third tab');
    await until(
      async () => (await page.locator('.orbit-bubble.is-focused').innerText()).includes('focus me'),
      'the focused file'
    );
  });

  await check('files that other programs add appear without a refresh', async () => {
    const page = await app.firstWindow();
    await sleep(300);
    fs.writeFileSync(path.join(first, 'added later.txt'), 'x');
    await until(() => page.getByText('added later.txt').count(), 'the new file');
  });

  await check('several folders opened at once each get a tab', async () => {
    const page = await app.firstWindow();
    const before = (await tabTitles(page)).length;
    await Promise.all(many.map((dir) => launchAgain(dir)));
    await until(async () => (await tabTitles(page)).length === before + many.length, 'one tab per folder');
    const titles = await tabTitles(page);
    for (const dir of many) assert.ok(titles.includes(path.basename(dir)), `${dir} has a tab`);
  });

  await check('a missing folder explains itself', async () => {
    const page = await app.firstWindow();
    await launchAgain(path.join(sandbox, 'not here'));
    await until(() => page.getByText('no longer exists').count(), 'the error message');
  });

  await check('New Window opens a second window in the same process', async () => {
    const page = await app.firstWindow();
    await page.evaluate((dir) => window.bubbleApi.openNewWindow(dir), second);
    await until(() => app.windows().length === 2, 'a second window');
    const other = app.windows()[1];
    await until(async () => (await tabTitles(other)).join() === path.basename(second), 'its tab');

    // Settings saved in one window reach the other.
    await page.evaluate(async () => {
      const settings = await window.bubbleApi.getSettings();
      await window.bubbleApi.saveSettings({ ...settings, showStatusBar: false });
    });
    await until(async () => (await other.locator('.status-bar').count()) === 0, 'synced settings');
  });

  await check('files copied in one window can be pasted in another', async () => {
    const [page, other] = app.windows();
    await page.evaluate((file) => window.bubbleApi.writeClipboardFiles([file], 'copy'), path.join(first, 'aaa.txt'));
    await other.bringToFront();
    await other.keyboard.press('Control+v');
    await until(() => fs.existsSync(path.join(second, 'aaa.txt')), 'the pasted file');
    assert.ok(fs.existsSync(path.join(first, 'aaa.txt')), 'a copy keeps the original');
    await page.evaluate((file) => window.bubbleApi.writeClipboardFiles([file], 'cut'), path.join(first, 'focus me.txt'));
    await other.keyboard.press('Control+v');
    await until(() => fs.existsSync(path.join(second, 'focus me.txt')), 'the moved file');
    await until(async () => (await page.evaluate(() => window.bubbleApi.readClipboardFiles())).paths.length === 0, 'an empty clipboard after the move');
    assert.ok(!fs.existsSync(path.join(first, 'focus me.txt')));
  });

  await check('a copied picture is pasted as a new file', async () => {
    const other = app.windows()[1];
    await app.evaluate(async ({ clipboard, ClipboardItem, nativeImage }) => {
      const image = nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 200), { width: 16, height: 16 });
      const png = new Blob([image.toPNG()], { type: 'image/png' });
      await clipboard.write([new ClipboardItem({ 'image/png': png })]);
    });
    await other.keyboard.press('Control+v');
    await until(() => fs.existsSync(path.join(second, 'Pasted image.png')), 'the image file');
    await other.keyboard.press('Control+v');
    await until(() => fs.existsSync(path.join(second, 'Pasted image - Copy.png')), 'a second image');
  });

  await check('files dropped from other programs are copied into the folder', async () => {
    const other = app.windows()[1];
    // The simulated drag can't carry other than plain file names.
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'bubble-drop-'));
    const dropped = path.join(elsewhere, 'dropped file.txt');
    fs.writeFileSync(dropped, 'dropped');
    // The browser's own drag events, as if the system had delivered the file.
    const cdp = await other.context().newCDPSession(other);
    const box = await other.locator('.orbit-stage').boundingBox();
    const data = { items: [], files: [dropped], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: box.x + 30, y: box.y + box.height / 2, data });
    }
    await other.evaluate(() => {
      const web = new DataTransfer();
      web.items.add(new File(['from the web'], 'web.txt'));
      const stage = document.querySelector('.orbit-stage');
      stage.dispatchEvent(new DragEvent('drop', { dataTransfer: web, bubbles: true, cancelable: true }));
    });
    await until(() => fs.existsSync(path.join(second, 'dropped file.txt')), 'the dropped file');
    await until(() => fs.readFileSync(path.join(second, 'web.txt'), 'utf8') === 'from the web', 'the dropped contents');
    assert.ok(fs.existsSync(dropped), 'the original stays');
    fs.rmSync(elsewhere, { recursive: true });
  });

  await check('a large copy shows progress, pauses, and cancels without leftovers', async () => {
    const [page] = app.windows();
    const big = path.join(makeDir('big'), 'big.bin');
    const target = makeDir('big target');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, 3 * 1024 ** 3);
    try {
      const copying = page.evaluate(([from, to]) => window.bubbleApi.copyItems([from], to, 'ask'), [big, target]);
      const card = page.locator('.job-card');
      // Paused at once, so that a fast disk can't finish first.
      await page.evaluate(() => new Promise((resolve) => {
        const stop = window.bubbleApi.onJobsChanged(([job]) => {
          if (!job) return;
          stop();
          resolve(window.bubbleApi.controlJob(job.id, 'pause'));
        });
      }));
      await sleep(700);
      await card.getByRole('button', { name: 'Resume' }).waitFor();
      const paused = await card.locator('.job-card-detail').innerText();
      assert.match(paused, /of 3\.0+ GB.*Paused/);
      await sleep(400);
      assert.equal(await card.locator('.job-card-detail').innerText(), paused, 'nothing moves while paused');

      await app.evaluate(({ dialog, BrowserWindow }) => {
        globalThis.asked = [];
        dialog.showMessageBox = async (_win, options) => {
          globalThis.asked.push(options.message);
          return { response: 0 };
        };
        BrowserWindow.getAllWindows().find((win) => win.webContents.id === 1)?.close();
      });
      await until(() => app.evaluate(() => globalThis.asked.length === 1), 'the question before closing');
      assert.equal(app.windows().length, 2, 'the window stays');

      await card.getByRole('button', { name: 'Cancel' }).click();
      assert.equal((await copying).cancelled, true);
      await until(async () => (await card.count()) === 0, 'the panel to go away');
      assert.deepEqual(fs.readdirSync(target), []);
    } finally {
      fs.rmSync(big, { force: true });
    }
  });
  await app.close();

  await check('a cold launch with a folder opens only that folder', async () => {
    app = await start([second]);
    const page = await app.firstWindow();
    await until(async () => (await tabTitles(page)).join() === path.basename(second), 'the folder tab');
    await app.close();
  });

  await check('folders opened during a cold launch are not lost', async () => {
    const launching = start([many[0]]);
    await new Promise((r) => setTimeout(r, 400));
    const extra = Promise.all([launchAgain(many[1]), launchAgain(many[2])]);
    app = await launching;
    await extra;
    const page = await app.firstWindow();
    await until(async () => (await tabTitles(page)).length === 3, 'three tabs');
    await app.close();
  });

  if (onWindows) {
    await check('a drive root with an escaped quote opens the drive', async () => {
      // This is exactly what `"app.exe" "%1"` produces for C:\.
      app = await start(['C:"']);
      const page = await app.firstWindow();
      await until(async () => (await tabTitles(page)).join() === 'C:', 'the C: tab');
      await app.close();
    });

    await check('files show their Windows icons and thumbnails', async () => {
      const dir = makeDir('pictures');
      fs.copyFileSync(path.join(root, 'build', 'icon.png'), path.join(dir, 'picture.png'));
      fs.writeFileSync(path.join(dir, 'text.txt'), 'x');
      app = await start([dir]);
      const page = await app.firstWindow();
      await page.locator('.orbit-bubble.is-focused').waitFor();
      await page.keyboard.press('Control+2');
      await until(async () => (await page.locator('.details-item-icon img').count()) === 2, 'two icons');
      const thumbnail = await page.evaluate(
        (file) => window.bubbleApi.getThumbnail(file, 256),
        path.join(dir, 'picture.png')
      );
      assert.match(String(thumbnail), /^data:image\/png;base64,/);
      await page.keyboard.press('Control+3');
      await until(() => page.locator('.grid-card-thumb').count(), 'the thumbnail');
      await app.close();
    });
  }

  // Needs administrator rights, and a machine where a spare drive bothers nobody.
  if (onWindows && process.env.GITHUB_ACTIONS === 'true') {
    await check('a plugged-in drive appears, is renamed, and is ejected while its folder is open', async () => {
      // diskpart can't read the special characters in the name of the sandbox.
      const diskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bubble-disk-'));
      const image = path.join(diskDir, 'usb.vhd');
      const diskpart = (...lines) => {
        const script = path.join(diskDir, 'diskpart.txt');
        fs.writeFileSync(script, lines.join('\r\n'));
        try {
          execFileSync('diskpart', ['/s', script], { stdio: 'pipe', timeout: 60_000 });
        } catch (err) {
          throw new Error(`diskpart: ${err.stdout}`);
        }
      };
      const powershell = (script) =>
        execFileSync('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], {
          encoding: 'utf8',
          timeout: 60_000,
        }).trim();
      try {
        diskpart(
          `create vdisk file="${image}" maximum=64 type=expandable`,
          'attach vdisk',
          'create partition primary',
          'format fs=ntfs quick label=BubbleUSB',
          'assign letter=V',
          'detach vdisk'
        );
        app = await start([]);
        const page = await app.firstWindow();
        await page.locator('.orbit-bubble.is-focused').waitFor();
        assert.equal(await page.getByText('BubbleUSB').count(), 0);
        // Windows gives the drive the letter it had before.
        const letter = powershell(
          `(Mount-DiskImage -ImagePath '${image}' -PassThru | Get-Disk | Get-Partition | Where-Object DriveLetter).DriveLetter`
        );
        assert.equal(letter, 'V');
        await until(() => page.getByText('BubbleUSB').count(), 'the new drive');
        const run = (...args) => page.evaluate((a) => window.bubbleApi.runDriveCommand(...a), args);
        assert.deepEqual(await run('rename', 'V:\\', 'Renamed'), { ok: true });
        await until(() => page.getByText('Renamed').count(), 'the new name');

        fs.mkdirSync('V:\\inner');
        await launchAgain('V:\\inner');
        await until(async () => (await tabTitles(page)).includes('inner'), 'the folder on the drive');
        await sleep(1500);
        assert.deepEqual(await run('eject', 'V:\\'), { ok: true });
        await until(() => page.getByText('no longer exists').count(), 'the message that it is gone');
        await app.close();
      } finally {
        // Problems here are only printed, so that they can't hide why the check failed.
        for (const [what, tidy] of [
          ['detach', () => powershell(`Dismount-DiskImage -ImagePath '${image}'`)],
          ['delete', () => fs.rmSync(diskDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })],
        ]) {
          try {
            tidy();
          } catch (err) {
            console.log(`      could not ${what} the disk image: ${err.message.replace(/\s+/g, ' ')}`);
          }
        }
      }
    });
  }
  console.log(`PASS: ${results.length} Electron checks`);
} catch (err) {
  console.error('FAIL:', err);
  for (const page of app?.windows() ?? []) {
    console.error('window:', await page.locator('body').innerText().catch((e) => e.message));
  }
  process.exitCode = 1;
  // Closing normally could stop at a question, so end the process this script started.
  try {
    app?.process().kill('SIGKILL');
  } catch {
    // It was closed already.
  }
} finally {
  for (let i = 0; i < 20; i += 1) {
    try {
      fs.rmSync(sandbox, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}
// What a failed check left open must not keep this script waiting.
process.exit();
