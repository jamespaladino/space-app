// Run by macOS at login and once a day (see schedule.js). Opens Sweep if it's
// due, and otherwise does nothing. It never looks at your files.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { APP_PATH, createSchedule, isDue } from './schedule.js';

const schedule = createSchedule();
if (isDue(await schedule.read())) {
  await promisify(execFile)('/usr/bin/open', [process.argv[2] ?? APP_PATH]);
  await schedule.used(); // so it isn't opened again tomorrow if you ignore it
}
