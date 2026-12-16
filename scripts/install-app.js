// Builds Sweep.app and puts it in /Applications. Needs Apple's command line
// tools (xcode-select --install).
//
//   npm run install-app                  # build and install, or update
//   npm run install-app -- --every 30    # also open it every 30 days (0 = never)
//   npm run install-app -- --to <dir>    # put it somewhere else (no schedule)
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { APP_ID, APP_PATH, createSchedule } from '../src/schedule.js';
import { EVERY } from '../src/settings.js';

const run = promisify(execFile);
const here = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));

async function main() {
  const { values } = parseArgs({ options: { every: { type: 'string' }, to: { type: 'string' } } });
  const every = values.every === undefined ? null : Number(values.every);
  if (every !== null && !EVERY.includes(every)) throw new Error(`--every must be one of ${EVERY.join(', ')}`);
  if (every !== null && values.to) throw new Error('The schedule only works with the app in /Applications.');
  const target = values.to ? path.join(path.resolve(values.to), 'Sweep.app') : APP_PATH;

  // Only ever replace our own app.
  const id = await run('/usr/bin/defaults', ['read', path.join(target, 'Contents/Info'), 'CFBundleIdentifier']).then((r) => r.stdout.trim(), () => null);
  const exists = await run('/bin/test', ['-e', target]).then(() => true, () => false);
  if (exists && id !== APP_ID) throw new Error(`${target} is a different app, so it was left alone.`);
  const { stdout: processes } = await run('/bin/ps', ['-axo', 'command='], { maxBuffer: 16 * 1024 * 1024 });
  if (processes.split('\n').some((p) => p.startsWith(`${target}/Contents/MacOS/`))) throw new Error('Quit Sweep first, then run this again.');

  const work = await mkdtemp(path.join(tmpdir(), 'sweep-app-'));
  try {
    const app = path.join(work, 'Sweep.app');
    await mkdir(path.join(app, 'Contents/MacOS'), { recursive: true });
    await mkdir(path.join(app, 'Contents/Resources'));
    await cp(here('app/Sweep.icns'), path.join(app, 'Contents/Resources/Sweep.icns'));
    const why = 'Sweep looks through the folder you choose to find things you could clean up.';
    const info = {
      CFBundleIdentifier: APP_ID, CFBundleName: 'Sweep', CFBundleExecutable: 'Sweep', CFBundleIconFile: 'Sweep',
      CFBundlePackageType: 'APPL', CFBundleShortVersionString: '0.1.0', CFBundleVersion: '1', LSMinimumSystemVersion: '12.0',
      NSHighResolutionCapable: true,
      NSDownloadsFolderUsageDescription: why, NSDesktopFolderUsageDescription: why, NSDocumentsFolderUsageDescription: why,
      NSAppleEventsUsageDescription: 'Sweep asks Finder to move the items you approve to the Trash, so you can put them back.',
      SweepNode: process.execPath, SweepMain: here('src/main.js'),
    };
    const plist = path.join(app, 'Contents/Info.plist');
    await writeFile(plist, JSON.stringify(info));
    await run('/usr/bin/plutil', ['-convert', 'xml1', plist]);
    await run('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-O2', '-Wall', '-Werror', '-mmacosx-version-min=12.0', '-framework', 'Cocoa', here('app/Sweep.m'), '-o', path.join(app, 'Contents/MacOS/Sweep')]);
    await run('/usr/bin/codesign', ['--force', '--sign', '-', app]);
    if (exists) await rm(target, { recursive: true });
    await run('/usr/bin/ditto', [app, target]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  console.log(`Installed ${target}`);
  if (every !== null) {
    await createSchedule().set(every);
    console.log(every ? `It will open if you haven't used it for ${every} days.` : 'It will only open when you open it.');
  }
}

main().catch((err) => {
  console.error(`install-app: ${err.stderr || err.message}`);
  process.exitCode = 1;
});
