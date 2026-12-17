import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { finderTrash } from '../src/trash.js';

// A stand-in for Finder on a temp folder: it refuses a whole request if it holds a bad item.
let dir;
let requests;
const finder = (bad, code = '-8') => async (paths) => {
  requests.push(paths.length);
  if (paths.some((p) => bad.includes(path.basename(p)))) return { code, error: 'refused' };
  for (const p of paths) await rm(p);
  return { trashedTo: paths.map((p) => `/trash/${path.basename(p)}`) };
};
const names = Array.from({ length: 16 }, (_, i) => `f${i}`);
const paths = () => names.map((n) => path.join(dir, n));
beforeEach(async () => {
  requests = [];
  dir = await mkdtemp(path.join(tmpdir(), 'sweep-trash-'));
  for (const p of paths()) await writeFile(p, 'x');
});
afterEach(() => rm(dir, { recursive: true, force: true })); // only ever the temp fixture

test('everything goes in one request, so there is one sound', async () => {
  const r = await finderTrash(paths(), { ask: finder([]) });
  assert.deepEqual(requests, [16]);
  assert.deepEqual(r.map((x) => x.trashedTo), names.map((n) => `/trash/${n}`));
});

test('a refused item is singled out and the rest still move', async () => {
  const r = await finderTrash(paths(), { ask: finder(['f5']) });
  assert.deepEqual(await readdir(dir), ['f5']);
  assert.deepEqual(r.map((x, i) => x.error && i).filter(Boolean), [5]);
  assert.equal(r[15].trashedTo, '/trash/f15');
  assert(requests.length < 10);
});

test('it does not keep asking when Finder is off limits or you cancelled', async () => {
  const r = await finderTrash(paths(), { ask: finder(['f5'], '-1743') });
  assert.deepEqual(requests, [16]);
  assert(r.every((x) => x.code === '-1743'));
});
