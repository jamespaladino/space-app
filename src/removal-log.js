import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const LOG_FILE = path.join(homedir(), 'Library/Application Support/Sweep/removed.json');

export async function readLog(file = LOG_FILE) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const entries = JSON.parse(text);
    if (Array.isArray(entries)) return entries;
  } catch {
    // fall through to the error below
  }
  throw new Error(`The removal log is damaged. Move it aside to start a new one: ${file}`);
}

export async function appendLog(entries, file = LOG_FILE) {
  const all = [...(await readLog(file)), ...entries];
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file); // never leaves a half-written log
}
