import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { analyze } from '../src/analyze.js';
import { DEFAULTS } from '../src/config.js';
import { details, thumbnail } from '../src/preview.js';
import { startServer } from '../src/server.js';

let root;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sweep-peek-'));
  await writeFile(path.join(root, 'note & "odd" name.txt'), 'hello');
  await writeFile(path.join(root, 'x.parts'), 'x');
});
after(() => rm(root, { recursive: true, force: true })); // only ever the temp fixture

test('draws what macOS can, gives up quickly on the rest, and leaves nothing behind', async () => {
  const temps = async () => (await readdir(tmpdir())).filter((f) => f.startsWith('sweep-preview-'));
  const before = await temps();
  const note = path.join(root, 'note & "odd" name.txt');
  const { mtimeMs } = await stat(note);
  const png = await thumbnail(note, { timeout: 10_000 });
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal((await stat(note)).mtimeMs, mtimeMs);
  const start = Date.now();
  assert.equal(await thumbnail(path.join(root, 'x.parts'), { timeout: 300 }), null);
  assert(Date.now() - start < 2000);
  assert.equal(await thumbnail(note, { signal: AbortSignal.abort() }), null);
  assert.deepEqual(await temps(), before);
  assert.deepEqual(Object.keys(await details(path.join(root, 'missing'))), ['kind', 'duration', 'width', 'height']);
});

test('the page gets previews by id only, with the token', async () => {
  const folder = path.join(root, 'scan');
  await mkdir(folder);
  await writeFile(path.join(folder, 'a.crdownload'), 'x');
  await writeFile(path.join(folder, 'b.txt'), 'x');
  const asked = [];
  const server = await startServer({ ...DEFAULTS, folder }, {
    port: 0, analyze: (c, p) => analyze(c, p, { cacheFile: null, appDirs: [] }),
    actions: { thumbnail: async (p) => (asked.push(path.basename(p)), p.endsWith('.txt') ? Buffer.from('png') : null), details: async () => ({ kind: 'Text' }) },
  });
  const call = (method, route, body, token = server.token) => fetch(`${server.origin}/api/${route}`, { method, headers: { 'X-Sweep-Token': token }, body: body && JSON.stringify(body) });
  try {
    let state;
    while ((state = await (await call('GET', 'state')).json()).status !== 'ready') await new Promise((r) => setTimeout(r, 20));
    const all = [...state.items, ...state.files];
    const id = (name) => all.find((i) => i.name === name).id;
    assert(all.every((i) => i.modifiedAt > 0));
    const res = await call('POST', 'thumbnail', { id: id('b.txt') });
    assert.deepEqual([res.status, res.headers.get('content-type').split(';')[0], await res.text()], [200, 'image/png', 'png']);
    assert.equal((await call('POST', 'thumbnail', { id: id('a.crdownload') })).status, 204);
    assert.equal((await (await call('POST', 'details', { id: id('b.txt') })).json()).kind, 'Text');
    assert.equal((await call('POST', 'thumbnail', { id: '/etc/hosts' })).status, 404);
    assert.equal((await call('POST', 'thumbnail', { id: id('b.txt') }, 'wrong')).status, 403);
    assert.deepEqual(asked, ['b.txt', 'a.crdownload']);
  } finally {
    await server.close();
  }
});
