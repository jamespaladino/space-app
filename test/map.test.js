import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveSelection, searchItems } from '../ui/selection.js';
import { treemap } from '../ui/treemap.js';
import { groupByType } from '../ui/types.js';

test('treemap areas match their values, fill the box and never overlap', () => {
  const values = [600, 300, 60, 25, 10, 4, 1];
  const rects = treemap(values, 10, 20, 500, 200);
  rects.forEach((r, i) => {
    assert(Math.abs(r.w * r.h - values[i] * 100) < 0.01, `area ${i}`);
    assert(r.x >= 10 - 1e-6 && r.y >= 20 - 1e-6 && r.x + r.w <= 510 + 1e-6 && r.y + r.h <= 220 + 1e-6, `inside ${i}`);
  });
  for (const [i, a] of rects.entries()) {
    for (const b of rects.slice(i + 1)) {
      const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;
      assert(!overlap);
    }
  }
});

test('treemap copes with empty input, zero sizes and no room', () => {
  assert.deepEqual(treemap([], 0, 0, 100, 100), []);
  assert.deepEqual(treemap([0, 0], 0, 0, 100, 100).map((r) => r.w * r.h), [0, 0]);
  for (const r of [...treemap([5, 0, 0], 0, 0, 100, 100), ...treemap([1, 2], 0, 0, 0, 50)]) {
    assert(Object.values(r).every(Number.isFinite));
  }
});

test('files group by type, largest first, and folders are not counted twice', () => {
  const f = (ext, size, kind = 'file') => ({ ext, size, kind });
  const types = groupByType([f('.mkv', 50), f('.mp4', 60), f('.pdf', 5), f('.parts', 70), f('.weird', 1), f('', 500, 'folder'), f('', 9, 'project'), f('.tar.gz', 2)]);
  assert.deepEqual(types.map((t) => [t.id, t.size]), [['video', 110], ['unfinished', 70], ['code', 9], ['document', 5], ['archive', 2], ['other', 1]]);
  assert.equal(types[0].hint, '.mkv, .mp4');
});

test('warns when an archive goes along with a file from its extracted folder', () => {
  const item = (relPath, dependsOn = [], kind = 'file') => ({ id: relPath, relPath, dependsOn, kind, size: 1 });
  const items = [item('a.zip', ['a']), item('a/x.mov'), item('a/copy.mov', ['x.mov']), item('x.mov')];
  const last = (...ids) => resolveSelection(items, new Set(ids)).lastCopies.map((i) => i.relPath);
  assert.deepEqual(last('a.zip'), []);
  assert.deepEqual(last('a/x.mov'), []);
  assert.deepEqual(last('a.zip', 'a/x.mov'), ['a.zip']);
  assert.deepEqual(last('a.zip', 'a/copy.mov'), []); // still has x.mov
  assert.deepEqual(last('a.zip', 'a/copy.mov', 'x.mov'), ['a.zip', 'a/copy.mov']);
});

test('search matches every word in the name, folder or reason, whatever the case or accent form', () => {
  const items = [{ relPath: 'Logos/Caf\u00e9 Menu.PDF', reasons: [] }, { relPath: 'menu.txt', reasons: ['Identical copy of list.txt'] }];
  const find = (q) => searchItems(items, q).map((i) => items.indexOf(i));
  assert.deepEqual(find('  '), [0, 1]);
  assert.deepEqual(find('menu'), [0, 1]);
  assert.deepEqual(find('pdf logos'), [0]);
  assert.deepEqual(find('cafe\u0301'), [0]);
  assert.deepEqual(find('identical'), [1]);
  assert.deepEqual(find('menu nothing'), []);
});

test('works out what was really moved', async () => {
  const { movedItems } = await import('../ui/selection.js');
  const moving = ['a', 'b', 'c', 'd'].map((relPath) => ({ relPath }));
  const names = (result) => movedItems(moving, result).map((i) => i.relPath);
  assert.deepEqual(names({ skipped: [], notAttempted: 0 }), ['a', 'b', 'c', 'd']);
  assert.deepEqual(names({ skipped: [{ relPath: 'b' }], notAttempted: 1 }), ['a', 'c']);
});
