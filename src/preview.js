// The picture and details for the preview pane. Read-only, like the scan.
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** A PNG of the file as Quick Look draws it, or null if macOS has no picture for it. */
export async function thumbnail(file, { signal, timeout = 2500 } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sweep-preview-'));
  try {
    // qlmanage never finishes for types it can't draw, hence the time limit.
    await run('/usr/bin/qlmanage', ['-t', '-s', '512', '-o', dir, file], { timeout, killSignal: 'SIGKILL', signal });
    const png = (await readdir(dir)).find((f) => f.endsWith('.png'));
    return png ? await readFile(path.join(dir, png)) : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }); // only the temporary folder made above
  }
}

/** What Finder would call it, and its dimensions and length if it has any. */
export async function details(file) {
  // `mdls -raw` answers in alphabetical order, so these are listed that way.
  const names = ['kMDItemDurationSeconds', 'kMDItemKind', 'kMDItemPixelHeight', 'kMDItemPixelWidth'];
  try {
    const { stdout } = await run('/usr/bin/mdls', ['-raw', ...names.flatMap((n) => ['-name', n]), file], { timeout: 5000 });
    const [duration, kind, height, width] = stdout.split('\0').map((v) => (v === '(null)' ? null : v));
    return { kind: kind || null, duration: Number(duration) || null, width: Number(width) || null, height: Number(height) || null };
  } catch {
    return { kind: null, duration: null, width: null, height: null };
  }
}
