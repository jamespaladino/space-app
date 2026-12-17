import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { classify } from '../src/classify.js';
import { DEFAULTS } from '../src/config.js';
import { readLog } from '../src/removal-log.js';
import { removeItems } from '../src/remove.js';
import { scan } from '../src/scanner.js';
import { startServer } from '../src/server.js';

let base;
let root;
let bin;
let logFile;
let asked;
const at = (n) => path.join(root, n);

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'sweep-remove-')));
  root = path.join(base, 'target');
  bin = path.join(base, 'fake-trash');
  logFile = path.join(base, 'log', 'removed.json');
  asked = [];
  for (const d of [root, bin, at('fonts'), path.join(base, 'outside')]) await mkdir(d);
  const old = Date.now() - 5 * 86_400_000;
  const files = [['a.pdf', 'same', 0], ['a (1).pdf', 'same', 1000], ['x.crdownload', 'partial', 0], ['fonts.zip', 'zip', 0], ['fonts/f.ttf', 'font data', 0]];
  for (const [name, body, later] of files) {
    await writeFile(at(name), body);
    await utimes(at(name), new Date(old), new Date(old + later));
  }
});
afterEach(() => rm(base, { recursive: true, force: true })); // only ever the temp fixture

// Stands in for Finder, so tests never touch the real Trash.
const fakeTrash = async (paths) => {
  asked.push(...paths);
  const out = [];
  for (const p of paths) {
    const trashedTo = path.join(bin, path.basename(p));
    await rename(p, trashedTo);
    out.push({ trashedTo });
  }
  return out;
};

async function prepare() {
  const s = await scan(root);
  const { findings } = classify(s, { config: DEFAULTS, apps: [] });
  const all = new Map(s.items.map((i) => [i.path, i]));
  const pick = (...names) => names.map((n) => findings.find((f) => f.relPath === n) ?? { ...all.get(at(n)), matches: [] });
  const opts = { root, rootReal: root, lookup: (p) => all.get(p), trash: fakeTrash, logFile, trashDevice: (await stat(root)).dev };
  return { pick, opts };
}

test('moves approved items and logs each one', async () => {
  const { pick, opts } = await prepare();
  const r = await removeItems(pick('a (1).pdf', 'x.crdownload', 'fonts.zip', 'fonts'), opts);
  assert.deepEqual(r.skipped, []);
  assert.equal(r.moved, 4);
  assert.deepEqual(await readdir(root), ['a.pdf']);
  const log = await readLog(logFile);
  assert.equal(log.length, 4);
  assert.equal(log[0].originalPath, at('a (1).pdf'));
  assert.equal(log[0].size, 4);
  assert.equal(log[0].reason, 'Identical copy of a.pdf');
  assert(!Number.isNaN(Date.parse(log[0].timestamp)));
});

test('dry run checks everything but moves and logs nothing', async () => {
  const { pick, opts } = await prepare();
  const items = pick('a (1).pdf', 'x.crdownload');
  await writeFile(at('x.crdownload'), 'changed!');
  const r = await removeItems(items, { ...opts, dryRun: true });
  assert.deepEqual([r.moved, r.skipped.length, asked.length], [1, 1, 0]);
  assert.deepEqual(await readLog(logFile), []);
});

const refuses = (name, item, change, why) =>
  test(`refuses: ${name}`, async () => {
    const { pick, opts } = await prepare();
    const items = pick(item);
    const over = await change();
    const r = await removeItems(items, { ...opts, ...over });
    assert.equal(r.moved, 0);
    assert.match(r.skipped[0].why, why);
    assert.deepEqual(asked, []);
  });

refuses('missing file', 'x.crdownload', () => rename(at('x.crdownload'), path.join(base, 'elsewhere')), /no longer there/);
refuses('changed contents', 'x.crdownload', () => writeFile(at('x.crdownload'), 'PARTIAL'), /changed/);
refuses('changed time only', 'x.crdownload', () => utimes(at('x.crdownload'), new Date(), new Date()), /changed/);
refuses('folder with a new file', 'fonts', () => writeFile(at('fonts/new.txt'), 'n'), /changed/);
refuses('file swapped for a symlink', 'x.crdownload', async () => {
  await rename(at('x.crdownload'), path.join(base, 'outside', 'x'));
  await symlink(path.join(base, 'outside', 'x'), at('x.crdownload'));
}, /no longer inside/);
refuses('parent folder swapped for a symlink', 'fonts/f.ttf', async () => {
  await rename(at('fonts'), path.join(base, 'outside', 'fonts'));
  await symlink(path.join(base, 'outside', 'fonts'), at('fonts'));
}, /no longer inside/);
refuses('duplicate whose original is gone', 'a (1).pdf', () => rename(at('a.pdf'), path.join(base, 'a')), /only copy/);
refuses('archive whose folder was emptied', 'fonts.zip', () => rename(at('fonts/f.ttf'), path.join(base, 'f')), /only copy/);
refuses('another drive', 'x.crdownload', async () => ({ trashDevice: -1 }), /another drive/);

test('an item that stays put is reported, not logged; a blocked Finder stops the run', async () => {
  const { pick, opts } = await prepare();
  const trash = async (paths) => paths.map(() => ({ code: '-1743', error: 'Not authorized' }));
  const r = await removeItems(pick('x.crdownload'), { ...opts, trash });
  assert.equal(r.moved, 0);
  assert.match(r.error, /Automation/);
  assert.deepEqual(await readLog(logFile), []);
});

test('an empty folder moves, unless something was put in it since the scan', async () => {
  await mkdir(at('hollow'));
  await mkdir(at('refilled'));
  await mkdir(at('relinked'));
  const { pick, opts } = await prepare();
  await writeFile(at('refilled/new.txt'), 'new');
  await symlink('/Applications', at('relinked/apps'));
  const r = await removeItems(pick('hollow', 'refilled', 'relinked'), opts);
  assert.deepEqual(asked, [at('hollow')]);
  assert.equal(r.skipped.length, 2);
});

test('a damaged log stops the run before anything moves', async () => {
  const { pick, opts } = await prepare();
  await mkdir(path.dirname(logFile));
  await writeFile(logFile, '{oops');
  await assert.rejects(removeItems(pick('x.crdownload'), opts), /damaged/);
  assert.deepEqual(asked, []);
});

test('server: moves by id, lists removals, then rescans', async () => {
  const analyze = async (config) => {
    const result = await scan(config.folder);
    return { scan: result, ...classify(result, { config, apps: [] }) };
  };
  const s = await startServer({ ...DEFAULTS, folder: root }, { port: 0, trash: fakeTrash, logFile, analyze });
  const call = async (method, route, body) => {
    const res = await fetch(`${s.origin}/api/${route}`, { method, headers: { 'X-Sweep-Token': s.token }, body: body && JSON.stringify(body) });
    return { http: res.status, body: await res.json() };
  };
  const until = async (route, status) => {
    for (;;) {
      const { body } = await call('GET', route);
      if (body.status === status) return body;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  try {
    const { items } = await until('state', 'ready');
    assert.equal((await call('POST', 'trash', { ids: ['/etc/hosts'] })).http, 409);
    assert.equal((await call('POST', 'trash', { ids: [] })).http, 400);
    const { id } = items.find((i) => i.name === 'x.crdownload');
    assert.equal((await call('POST', 'trash', { ids: [id] })).http, 200);
    assert.equal((await until('trash', 'done')).result.moved, 1);
    assert.equal((await readLog(logFile)).at(-1).originalPath, at('x.crdownload'));
    assert(!(await until('state', 'ready')).items.some((i) => i.name === 'x.crdownload'));
    assert.deepEqual(asked, [at('x.crdownload')]);

    // A file no rule flagged, picked on the storage map.
    const { files } = await until('state', 'ready');
    const font = files.find((f) => f.relPath === 'fonts/f.ttf');
    assert.equal((await call('POST', 'trash', { ids: [font.id] })).http, 200);
    assert.equal((await until('trash', 'done')).result.moved, 1);
    const entry = (await readLog(logFile)).at(-1);
    assert.deepEqual([entry.originalPath, entry.reason], [at('fonts/f.ttf'), 'Chosen by you on the storage map']);
  } finally {
    await s.close();
  }
});

test('moves everything in one request, and progress only goes up', async () => {
  const { pick, opts } = await prepare();
  const requests = [];
  const seen = [];
  const trash = (paths) => (requests.push(paths.length), fakeTrash(paths));
  await removeItems(pick('a (1).pdf', 'x.crdownload', 'fonts.zip', 'fonts'), { ...opts, trash, onProgress: (p) => seen.push(p.done) });
  assert.deepEqual(requests, [4]);
  assert.deepEqual(seen, seen.toSorted((a, b) => a - b));
  assert(seen.at(-1) <= 4);
});
