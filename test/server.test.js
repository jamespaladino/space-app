import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { analyze } from '../src/analyze.js';
import { DEFAULTS } from '../src/config.js';
import { startServer } from '../src/server.js';
import { resolveSelection } from '../ui/selection.js';

let root;
let server;
const calls = [];
const picks = [];
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sweep-server-'));
  await writeFile(path.join(root, 'a.zip'), 'zip');
  await mkdir(path.join(root, 'a'));
  await writeFile(path.join(root, 'a', 'x.txt'), 'contents');
  server = await startServer({ ...DEFAULTS, folder: root }, {
    port: 0,
    analyze: (c, p) => analyze(c, p, { cacheFile: null, appDirs: [] }),
    actions: { reveal: async (p) => calls.push(['reveal', p]), preview: async (p) => calls.push(['preview', p]), chooseFolder: async () => picks.shift() },
  });
});
after(async () => {
  await server.close();
  await rm(root, { recursive: true, force: true }); // only ever the temp fixture
});

const call = (method, route, { token = server.token, body } = {}) =>
  fetch(`${server.origin}${route}`, { method, headers: { 'X-Sweep-Token': token }, body: body && JSON.stringify(body) });
async function ready() {
  for (;;) {
    const s = await (await call('GET', '/api/state')).json();
    if (s.status !== 'scanning' && s.status !== 'starting') return s;
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('API needs the token and the right Host', async () => {
  assert.equal((await call('GET', '/api/state', { token: 'wrong' })).status, 403);
  assert.equal((await call('GET', '/')).status, 200);
  assert.match((await call('GET', '/icon.svg')).headers.get('content-type'), /^image\/svg\+xml/);
  const status = await new Promise((resolve, reject) => {
    const { port } = new URL(server.origin);
    http.get({ host: '127.0.0.1', port, path: '/', headers: { Host: 'evil.example' } }, (r) => resolve(r.resume().statusCode)).on('error', reject);
  });
  assert.equal(status, 403);
});

test('actions work by id only, and report missing or outdated items', async () => {
  const { items } = await ready();
  const zip = items.find((i) => i.name === 'a.zip');
  assert.deepEqual(zip.dependsOn, ['a']);
  assert(zip.lastUsedAt > 0);
  const { files } = await ready();
  assert.deepEqual(files.map((f) => [f.relPath, f.verdict]), [['a/x.txt', null]]); // unflagged, for the storage map
  assert.equal((await call('POST', '/api/reveal', { body: { id: zip.id } })).status, 200);
  assert.deepEqual(calls, [['reveal', path.join(root, 'a.zip')]]);
  assert.equal((await call('POST', '/api/reveal', { body: { path: '/etc/hosts' } })).status, 404);
  await rm(path.join(root, 'a.zip'));
  assert.equal((await call('POST', '/api/preview', { body: { id: zip.id } })).status, 410);
  await call('POST', '/api/scan');
  await ready();
  assert.equal((await call('POST', '/api/reveal', { body: { id: zip.id } })).status, 404);
  assert.equal(calls.length, 1);
});

test('choosing a folder scans it, cancelling changes nothing, and it replaces a running scan', async () => {
  const other = path.join(root, 'a');
  picks.push(null, `${other}/`);
  const choose = async () => (await call('POST', '/api/choose-folder', { body: { path: '/etc' } })).json();
  assert.deepEqual(await choose(), { changed: false });
  assert.equal((await ready()).folder, root);
  await call('POST', '/api/scan');
  assert.deepEqual(await choose(), { changed: true });
  const s = await ready();
  assert.equal(s.folder, other);
  assert.equal(s.fileCount, 1);
});

const it = (relPath, size = 1, dependsOn = []) => ({ id: relPath, relPath, size, dependsOn });

test('selection: a ticked folder covers its contents, counted once', () => {
  const r = resolveSelection([it('d', 10), it('d/a', 4), it('dd', 1)], new Set(['d', 'd/a', 'dd']));
  assert.deepEqual(r.moving.map((i) => i.id), ['d', 'dd']);
  assert.equal(r.size, 11);
  assert.equal(r.covered.get('d/a'), 'd');
});

test('selection: warns only when no copy would be left', () => {
  const items = [it('a.zip', 1, ['a']), it('a (1).zip', 1, ['a.zip']), it('a')];
  const last = (...ids) => resolveSelection(items, new Set(ids)).lastCopies.map((i) => i.id);
  assert.deepEqual(last('a (1).zip', 'a.zip'), []); // still unzipped in a/
  assert.deepEqual(last('a.zip', 'a'), ['a.zip']);
  assert.deepEqual(last('a (1).zip', 'a'), []);
  assert.deepEqual(resolveSelection([it('x', 1, ['d/x']), it('d')], new Set(['x', 'd'])).lastCopies.map((i) => i.id), ['x']);
});

test('a screenshot’s age is left to its column, but other reasons stay', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sweep-shots-'));
  await writeFile(path.join(dir, 'Screenshot 1.png'), 'one picture');
  await writeFile(path.join(dir, 'Screenshot 2.png'), 'another, saved twice');
  await writeFile(path.join(dir, 'Screenshot 2 (1).png'), 'another, saved twice');
  const own = await startServer({ ...DEFAULTS, folder: dir, screenshotAgeDays: -1 }, {
    port: 0, analyze: (c, p) => analyze(c, p, { cacheFile: null, appDirs: [] }),
  });
  try {
    let state;
    do state = await (await fetch(`${own.origin}/api/state`, { headers: { 'X-Sweep-Token': own.token } })).json();
    while (state.status !== 'ready');
    const reasons = Object.fromEntries(state.items.map((i) => [i.name, i.reasons]));
    assert.deepEqual(reasons['Screenshot 1.png'], []);
    assert.deepEqual(reasons['Screenshot 2 (1).png'], ['Identical copy of Screenshot 2.png']);
  } finally {
    await own.close();
    await rm(dir, { recursive: true, force: true }); // only ever the temp fixture
  }
});
