// Batched Spotlight lookups. Read-only.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const BATCH = 200;

// `mdls -raw` prints attributes in alphabetical order whatever order they are
// requested in, so this list must stay sorted.
const ATTRS = ['kMDItemDateAdded', 'kMDItemIsScreenCapture', 'kMDItemLastUsedDate'];
const EMPTY = { addedAt: null, isScreenCapture: false, lastUsedAt: null };

function parseDate(s) {
  if (!s || s === '(null)') return null;
  const ms = Date.parse(s.replace(/^(\S+) (\S+) ([+-]\d{2})(\d{2})$/, '$1T$2$3:$4'));
  return Number.isNaN(ms) ? null : ms;
}

async function lookup(paths) {
  try {
    const { stdout } = await run('/usr/bin/mdls', ['-raw', ...ATTRS.flatMap((a) => ['-name', a]), ...paths], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const v = stdout.split('\0');
    if (v.length !== paths.length * ATTRS.length) throw new Error('unexpected mdls output');
    return paths.map((_, i) => ({
      addedAt: parseDate(v[i * 3]),
      isScreenCapture: v[i * 3 + 1] === '1',
      lastUsedAt: parseDate(v[i * 3 + 2]),
    }));
  } catch {
    // One vanished file makes mdls abandon the whole batch: split to isolate it.
    if (paths.length === 1) return [EMPTY];
    const mid = paths.length >> 1;
    return [...(await lookup(paths.slice(0, mid))), ...(await lookup(paths.slice(mid)))];
  }
}

export async function spotlightMetadata(paths, onProgress = () => {}) {
  const out = new Map();
  for (let i = 0; i < paths.length; i += BATCH) {
    const chunk = paths.slice(i, i + BATCH);
    const found = await lookup(chunk);
    chunk.forEach((p, j) => out.set(p, found[j]));
    onProgress(Math.min(i + BATCH, paths.length), paths.length);
  }
  return out;
}
