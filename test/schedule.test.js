import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { agentPlist, createSchedule, isDue, LABEL, nextOpening } from '../src/schedule.js';
import { startServer } from '../src/server.js';
import { createSettings } from '../src/settings.js';

let root;
before(async () => (root = await mkdtemp(path.join(tmpdir(), 'sweep-schedule-'))));
after(() => rm(root, { recursive: true, force: true })); // only ever the temp fixture

// Stands in for launchctl, so tests never touch the real one.
async function setup(name, { hasApp = true, refuse = false } = {}) {
  const dir = path.join(root, name);
  await mkdir(dir);
  const calls = [];
  let loaded = false;
  const launchctl = async (verb) => {
    if (verb === 'print') {
      if (!loaded) throw new Error('not found');
      return;
    }
    calls.push(verb);
    if (verb === 'bootstrap' && refuse) throw Object.assign(new Error('failed'), { stderr: 'Bootstrap failed: 5' });
    loaded = verb === 'bootstrap';
  };
  const app = path.join(dir, 'Sweep.app');
  if (hasApp) await mkdir(app);
  const agent = path.join(dir, 'agents', 'a.plist');
  const file = path.join(dir, 'settings.json');
  const settings = createSettings(file);
  return { calls, agent, file, settings, schedule: createSchedule({ settings, agent, app, launchctl }) };
}
const exists = (p) => access(p).then(() => true, () => false);

test('due after whole days since it was last used, whatever the time of day', () => {
  const s = { every: 30, lastUsed: new Date(2026, 0, 1, 18, 30).toISOString() };
  assert.equal(nextOpening(s).getTime(), new Date(2026, 0, 31).getTime());
  assert.equal(isDue(s, new Date(2026, 0, 30, 23, 59)), false);
  assert.equal(isDue(s, new Date(2026, 0, 31, 10)), true); // before 18:30
  assert.equal(isDue(s, new Date(2026, 5, 1)), true); // the Mac was off for months
  assert.equal(isDue({ ...s, every: 0 }, new Date(2030, 0, 1)), false);
  assert.equal(isDue({ every: 30, lastUsed: null }), false);
});

test('choosing a schedule adds one launchd entry, and Never removes it', async () => {
  const { schedule, settings, calls, agent } = await setup('switch');
  assert.equal((await schedule.get()).every, 0);
  await schedule.set(30);
  assert.equal((await schedule.get()).every, 30);
  assert(nextOpening(await settings.read()) > Date.now() + 28 * 86_400_000);
  assert(await exists(agent));
  await schedule.set(7);
  assert.deepEqual(calls, ['bootstrap']); // only the saved number changes
  await schedule.set(0);
  assert.deepEqual(calls, ['bootstrap', 'bootout']);
  assert.equal(await exists(agent), false);
  assert.equal(nextOpening(await settings.read()), null);
  await schedule.set(0); // already off
});

test('using Sweep restarts the wait and keeps the choice', async () => {
  const { schedule, settings } = await setup('used');
  await schedule.set(14);
  await settings.update({ lastUsed: new Date(2026, 2, 1, 9).toISOString() });
  assert.equal(nextOpening(await settings.read()).getTime(), new Date(2026, 2, 15).getTime());
});

test('refuses unknown values and a missing app, and stays off if macOS refuses', async () => {
  const a = await setup('no-app', { hasApp: false });
  await assert.rejects(a.schedule.set(30), /Install the Sweep app/);
  await assert.rejects(a.schedule.set(3), /Unknown schedule/);
  await assert.rejects(a.schedule.set('30'), /Unknown schedule/);
  assert.equal(await exists(a.agent), false);
  const b = await setup('refused', { refuse: true });
  await assert.rejects(b.schedule.set(30), /Bootstrap failed: 5/);
  assert.equal((await b.schedule.get()).every, 0);
});

test('a damaged settings file means the defaults', async () => {
  const { settings, file } = await setup('damaged');
  for (const text of ['{oops', 'null', '{"every":"30","lastUsed":"never"}']) {
    await writeFile(file, text);
    assert.deepEqual(await settings.read(), { every: 0, lastUsed: null, appearance: 'system' });
  }
});

test('the launchd entry is valid, also with unusual paths', async () => {
  const file = path.join(root, 'check.plist');
  await writeFile(file, agentPlist({ node: '/usr/bin/node', check: '/a & <b>/check.js', app: '/Applications/Sweep.app' }));
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
  assert.equal(plist.Label, LABEL);
  assert.deepEqual(plist.ProgramArguments, ['/usr/bin/node', '/a & <b>/check.js', '/Applications/Sweep.app']);
});

test('the page changes the schedule, and Sweep stops once no page is open', async () => {
  const { schedule, settings, file } = await setup('server');
  const folder = path.join(root, 'empty');
  await mkdir(folder);
  let idle;
  const stopped = new Promise((r) => (idle = r));
  const server = await startServer({ ...DEFAULTS, folder }, {
    port: 0, settings, schedule, idleMs: 150, onIdle: idle,
    analyze: async () => new Promise(() => {}), actions: {},
  });
  const call = (method, route, body, token = server.token) =>
    fetch(`${server.origin}/api/${route}`, { method, headers: { 'X-Sweep-Token': token }, body: body && JSON.stringify(body) });
  try {
    assert.equal((await call('GET', 'page', undefined, 'wrong')).status, 403);
    const page = await call('GET', 'page');
    const reader = page.body.getReader();
    await reader.read();
    assert.equal((await (await call('POST', 'settings', { every: 90 })).json()).every, 90);
    assert.equal((await call('POST', 'settings', { every: 1 })).status, 400);
    const html = async () => (await fetch(server.origin)).text();
    assert.match(await html(), /<html data-appearance="system" /);
    const both = await (await call('POST', 'settings', { appearance: 'dark' })).json();
    assert.deepEqual([both.appearance, both.every], ['dark', 90]); // each choice leaves the other alone
    assert.match(await html(), /<html data-appearance="dark" /);
    assert.equal((await call('POST', 'settings', { appearance: '"><script>' })).status, 400);
    assert(JSON.parse(await readFile(file, 'utf8')).lastUsed);
    assert.equal(await Promise.race([stopped.then(() => 'stopped'), new Promise((r) => setTimeout(r, 400, 'open'))]), 'open');
    await reader.cancel();
    await stopped;
  } finally {
    await server.close();
  }
});
