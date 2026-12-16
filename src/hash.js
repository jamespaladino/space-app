// Streaming SHA-256 with a small cache kept outside the scanned folder.
//
// The cache also protects the atime fallback: reading a file to hash it can bump
// its atime, which would make the next scan think the user had just opened it.
// We remember the atime from before our own read and report that instead.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const CACHE_FILE = path.join(homedir(), 'Library/Caches/Sweep/hashes.json');

export function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file, { highWaterMark: 1024 * 1024 })
      .on('error', reject)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')));
  });
}

export class HashCache {
  constructor(file) {
    this.file = file; // null = in-memory only
    this.entries = {};
  }

  async load() {
    if (!this.file) return this;
    try {
      this.entries = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      this.entries = {}; // missing or corrupt: just rehash
    }
    return this;
  }

  async save() {
    if (!this.file) return;
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(this.entries), { mode: 0o600 });
    await rename(tmp, this.file);
  }

  #get(st) {
    const e = this.entries[`${st.dev}:${st.ino}`];
    return e && e.size === st.size && e.mtimeMs === st.mtimeMs ? e : null;
  }

  trueAtime(st) {
    const e = this.#get(st);
    return e && e.atimeAfter === st.atimeMs ? e.atimeBefore : st.atimeMs;
  }

  // Returns null if the file changed since `st` was taken.
  async hash(file, st) {
    const cached = this.#get(st);
    if (cached) return cached.hash;
    const hash = await sha256(file);
    const after = await lstat(file);
    if (after.size !== st.size || after.mtimeMs !== st.mtimeMs) return null;
    this.entries[`${st.dev}:${st.ino}`] = {
      size: st.size, mtimeMs: st.mtimeMs, hash, atimeBefore: st.atimeMs, atimeAfter: after.atimeMs,
    };
    return hash;
  }
}
