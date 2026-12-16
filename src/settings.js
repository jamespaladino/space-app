// Your choices on the Settings page, and when you last used Sweep.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const EVERY = [0, 7, 14, 30, 90]; // days between openings; 0 is never
export const APPEARANCES = ['system', 'light', 'dark'];

export function createSettings(file = path.join(homedir(), 'Library/Application Support/Sweep/settings.json')) {
  async function read() {
    let saved = null;
    try {
      saved = JSON.parse(await readFile(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    }
    return {
      every: EVERY.includes(saved?.every) ? saved.every : 0,
      lastUsed: Number.isFinite(Date.parse(saved?.lastUsed)) ? saved.lastUsed : null,
      appearance: APPEARANCES.includes(saved?.appearance) ? saved.appearance : 'system',
    };
  }

  // One change at a time, so two at once can't undo each other.
  let last = Promise.resolve();
  return {
    read,
    update: (changes) =>
      (last = last.catch(() => {}).then(async () => {
        const settings = { ...(await read()), ...changes };
        await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
        await rename(tmp, file);
      })),
  };
}
