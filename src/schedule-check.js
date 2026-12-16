// Run by macOS at login and once a day (see schedule.js). Opens Sweep if it's
// due, and otherwise does nothing. It never looks at your files.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { APP_PATH, isDue } from './schedule.js';
import { createSettings } from './settings.js';

const settings = createSettings();
if (isDue(await settings.read())) {
  await promisify(execFile)('/usr/bin/open', [process.argv[2] ?? APP_PATH]);
  await settings.update({ lastUsed: new Date().toISOString() }); // so it isn't opened again tomorrow if you ignore it
}
