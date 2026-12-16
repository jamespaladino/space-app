// Opens Sweep by itself every so often, if you haven't used it in that time.
//
// macOS (launchd) runs schedule-check.js when you log in and once a day. That
// only compares dates, and opens the app when it's due. Asking daily, rather
// than setting one date a month away, means a Mac that was asleep or off that
// day catches up later. Choosing "Never" removes the launchd entry completely.
import { execFile } from 'node:child_process';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createSettings, EVERY } from './settings.js';

const run = promisify(execFile);
export const APP_ID = 'local.sweep.app';
export const APP_PATH = '/Applications/Sweep.app';
export const LABEL = 'local.sweep.schedule';
const CHECK = fileURLToPath(new URL('./schedule-check.js', import.meta.url));

/** The day it next opens, or null. Whole calendar days, so the time of day you last used it doesn't matter. */
export function nextOpening({ every = 0, lastUsed = null }) {
  if (!every || !lastUsed) return null;
  const d = new Date(lastUsed);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + every);
}

export const isDue = (settings, now = new Date()) => {
  const next = nextOpening(settings);
  return next !== null && now >= next;
};

const xml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

export function agentPlist({ node = process.execPath, check = CHECK, app = APP_PATH } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>${[node, check, app].map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  <key>AssociatedBundleIdentifiers</key><string>${APP_ID}</string>
  <key>RunAtLoad</key><true/>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>10</integer><key>Minute</key><integer>0</integer></dict>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
`;
}

export function createSchedule({
  settings = createSettings(),
  agent = path.join(homedir(), `Library/LaunchAgents/${LABEL}.plist`),
  app = APP_PATH,
  launchctl = (...args) => run('/bin/launchctl', args),
} = {}) {
  const domain = `gui/${userInfo().uid}`;
  const job = `${domain}/${LABEL}`;

  // One change at a time, so two quick clicks can't overlap.
  let last = Promise.resolve();
  const inTurn = (fn) => (last = last.catch(() => {}).then(fn));

  const hasApp = () => access(app).then(() => true, () => false);
  const isLoaded = () => launchctl('print', job).then(() => true, () => false);

  async function turnOn() {
    const want = agentPlist({ app });
    const have = await readFile(agent, 'utf8').catch(() => null);
    const loaded = await isLoaded();
    if (loaded && have === want) return;
    if (loaded) await launchctl('bootout', job);
    await mkdir(path.dirname(agent), { recursive: true });
    await writeFile(agent, want);
    await launchctl('bootstrap', domain, agent);
  }

  async function turnOff() {
    if (await isLoaded()) await launchctl('bootout', job);
    // Sweep's own launchd entry, at a fixed path. Never one of your files.
    await unlink(agent).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
    });
  }

  return {
    async get() {
      return { every: (await settings.read()).every, options: EVERY, hasApp: await hasApp() };
    },
    set: (every) =>
      inTurn(async () => {
        if (!EVERY.includes(every)) throw Object.assign(new Error('Unknown schedule'), { status: 400 });
        if (every && !(await hasApp())) throw Object.assign(new Error('Install the Sweep app first: npm run install-app'), { status: 409 });
        const { lastUsed } = await settings.read();
        // Saved first: launchd checks as soon as it's switched on.
        await settings.update({ every, lastUsed: lastUsed ?? new Date().toISOString() });
        try {
          await (every ? turnOn() : turnOff());
        } catch (err) {
          if (every) await settings.update({ every: 0 });
          throw new Error(`macOS didn’t accept the schedule: ${String(err.stderr || err.message).trim()}`);
        }
      }),
  };
}
