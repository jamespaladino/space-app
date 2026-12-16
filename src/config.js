import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONFIG_PATH = fileURLToPath(new URL('../sweep.config.json', import.meta.url));

export const DEFAULTS = {
  folder: '~/Downloads',
  maxDepth: 5,
  largeFileMB: 500,
  largeFileIdleDays: 90,
  staleIdleDays: 180,
  screenshotAgeDays: 30,
  incompleteActiveHours: 24,
  port: 4177,
};

export function expandHome(p) {
  return p === '~' || p.startsWith('~/') ? path.join(homedir(), p.slice(1)) : p;
}

export async function loadConfig(overrides = {}, file = CONFIG_PATH) {
  let fromFile = {};
  try {
    fromFile = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`Could not read ${file}: ${err.message}`);
  }
  const given = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined));
  const config = { ...DEFAULTS, ...fromFile, ...given };
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    if (typeof fallback === 'number' && !(Number.isFinite(config[key]) && config[key] >= 0)) {
      throw new Error(`Config value "${key}" must be a number of 0 or more`);
    }
  }
  if (config.maxDepth < 1) throw new Error('Config value "maxDepth" must be at least 1');
  config.folder = path.resolve(expandHome(config.folder));
  return config;
}
