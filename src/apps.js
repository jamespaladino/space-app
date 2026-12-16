import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const APP_DIRS = ['/Applications', path.join(homedir(), 'Applications')];

// Some apps sit one folder down (e.g. /Applications/DaVinci Resolve/).
export async function installedApps(dirs = APP_DIRS, depth = 2) {
  const found = new Set();
  async function walk(dir, left) {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.name.endsWith('.app')) found.add(e.name.slice(0, -4));
      else if (e.isDirectory() && left > 1) await walk(path.join(dir, e.name), left - 1);
    }
  }
  for (const d of dirs) await walk(d, depth);
  return [...found].sort();
}

const NOISE = new Set(`mac macos osx os darwin universal arm64 aarch64 arm x64 x86 amd64 intel silicon apple
  installer install setup full latest stable release beta signed app for the copy`.split(/\s+/));
const ALIASES = { vscode: 'visualstudiocode', code: 'visualstudiocode', zoom: 'zoomus' };

function parse(name) {
  const tokens = name
    .replace(/x86_64/gi, ' ')
    .replace(/\(\d+\)/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}.]+/u)
    .flatMap((t) => (/^v?\d+(\.\d+)*$/.test(t) ? [t] : t.split('.')))
    .filter(Boolean);
  const isVersion = (t) => /^v?\d+(\.\d+)*[a-z]?\d*$/.test(t);
  const words = tokens.filter((t) => !NOISE.has(t) && !isVersion(t));
  const major = tokens.find(isVersion)?.match(/\d+/)[0] ?? null;
  const joined = words.join('');
  return { words, major, key: ALIASES[joined] ?? joined };
}

/** @returns {{ app: string, strength: 'strong'|'weak' } | null} */
export function matchInstalledApp(installerBaseName, apps) {
  const inst = parse(installerBaseName);
  if (!inst.key) return null;
  let weak = null;
  for (const app of apps) {
    const a = parse(app);
    if (!a.key) continue;
    if (a.key === inst.key) {
      // "Highland 2" is a different product from "Highland 1".
      if (a.major == null || a.major === inst.major) return { app, strength: 'strong' };
      weak ??= app;
      continue;
    }
    const [short, long] = a.key.length < inst.key.length ? [a, inst] : [inst, a];
    if (short.key.length >= 4 && (long.key.startsWith(short.key) || short.words.every((w) => long.words.includes(w)))) weak ??= app;
  }
  return weak && { app: weak, strength: 'weak' };
}
