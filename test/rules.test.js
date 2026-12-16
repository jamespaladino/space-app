import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { matchInstalledApp } from '../src/apps.js';
import { classify, summarize } from '../src/classify.js';
import { DEFAULTS, loadConfig } from '../src/config.js';
import { rules } from '../src/rules/index.js';
import { scan } from '../src/scanner.js';

const DAY = 86_400_000;
const NOW = Date.now();
const APPS = ['Figma', 'Google Chrome', 'Highland 2', 'Visual Studio Code', 'zoom.us', 'Pages', 'CleanMyMac X', 'Icon Composer'];
const rule = (id) => rules.find((r) => r.id === id);
const ctx = { config: DEFAULTS, now: NOW, apps: APPS, foldersIn: () => [] };

// Build an item by hand where a real file can't have the needed age or size.
function item(name, over = {}) {
  const at = NOW - (over.days ?? 0) * DAY;
  return {
    path: `/t/${name}`, relPath: name, name, ext: path.extname(name).toLowerCase(), kind: 'file', size: 1000, fileCount: 1,
    createdAt: at, modifiedAt: at, lastOpenedAt: at, activeAt: at, lastOpenedSource: 'spotlight', ...over,
  };
}

let root;
let result;
let byPath;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'sweep-test-'));
  const put = async (rel, body, daysOld) => {
    const p = path.join(root, rel);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, body);
    if (daysOld) await utimes(p, new Date(NOW - daysOld * DAY), new Date(NOW - daysOld * DAY));
  };
  await put('report.pdf', 'same bytes', 20);
  await put('report (1).pdf', 'same bytes', 10);
  await put('other.pdf', 'diff bytes'); // same size, different content
  await put('empty-a', '');
  await put('empty-b', '');
  await put('movie.mp4.crdownload', 'x', 5);
  await put('active.crdownload', 'y');
  await put('fonts.zip', 'zip');
  await put('fonts/a.ttf', 'font data');
  await put('partial.zip', 'a fairly long archive body');
  await put('partial/a.txt', '1');
  await put('kit (1).zip', 'zip!');
  await put('kit/a.txt', 'kit contents');
  await put('lonely.zip', 'zip!!');
  await put('Figma-124.5.dmg', 'dmg1');
  await put('Unknown Thing.pkg', 'pkg22');
  await put('project/package.json', '{"a":1234}');
  await put('project/copy.pdf', 'same bytes');
  await put('Tool.app/Contents/copy.pdf', 'same bytes');
  await put('.DS_Store', 'junk');
  await symlink(path.join(root, 'report.pdf'), path.join(root, 'link.pdf'));
  await symlink('/Applications', path.join(root, 'linkdir'));
  result = await scan(root, { maxDepth: 5 });
  byPath = new Map(classify(result, { config: DEFAULTS, apps: APPS }).findings.map((f) => [f.relPath, f]));
});
after(() => rm(root, { recursive: true, force: true })); // only ever the temp fixture

test('scanner skips symlinks, system files, and the insides of packages and projects', () => {
  const names = result.items.map((i) => i.relPath);
  for (const hidden of ['link.pdf', 'linkdir', '.DS_Store', 'project/copy.pdf', 'Tool.app/Contents/copy.pdf']) {
    assert(!names.includes(hidden), hidden);
  }
  assert.equal(result.items.find((i) => i.name === 'Tool.app').size, 10);
  assert.equal(result.items.find((i) => i.name === 'project').kind, 'project');
});

test('scanner respects maxDepth but still counts deeper bytes', async () => {
  const shallow = await scan(root, { maxDepth: 1 });
  assert(!shallow.items.some((i) => i.relPath === 'fonts/a.ttf'));
  assert.equal(shallow.items.find((i) => i.relPath === 'fonts').size, 9);
});

test('scanning twice gives the same last-opened dates despite hashing', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sweep-cache-'));
  try {
    const old = new Date(NOW - 300 * DAY);
    const files = ['a', 'b'].map((n) => path.join(dir, 'files', n));
    await mkdir(path.join(dir, 'files'));
    for (const f of files) {
      await writeFile(f, 'identical');
      await utimes(f, old, old);
    }
    const opts = { cacheFile: path.join(dir, 'cache', 'hashes.json') };
    const pick = (r) => r.items.map((i) => [i.name, i.lastOpenedAt]).sort();
    const first = pick(await scan(path.join(dir, 'files'), opts));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(pick(await scan(path.join(dir, 'files'), opts)), first);
    assert.equal(Math.round((await stat(files[0])).mtimeMs), old.getTime());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('incomplete downloads: old ones safe, active ones review', () => {
  assert.equal(byPath.get('movie.mp4.crdownload').verdict, 'safe');
  assert.equal(byPath.get('active.crdownload').verdict, 'review');
  const r = rule('incomplete-download');
  for (const ext of ['part', 'download', 'partial']) assert.equal(r.evaluate(item(`f.${ext}`, { days: 3 }), ctx).verdict, 'safe');
  assert.equal(r.evaluate(item('f.pdf', { days: 3 }), ctx), null);
});

test('duplicates: oldest kept, others safe, same-size and empty files ignored', () => {
  const dup = byPath.get('report (1).pdf');
  assert.equal(dup.verdict, 'safe');
  assert.equal(dup.matches[0].reason, 'Identical copy of report.pdf');
  assert.equal(dup.matches[0].dependsOn, path.join(root, 'report.pdf'));
  for (const kept of ['report.pdf', 'other.pdf', 'empty-a', 'empty-b']) assert(!byPath.has(kept), kept);
});

test('archives: safe only beside a matching, plausible folder', () => {
  assert.equal(byPath.get('fonts.zip').verdict, 'safe');
  assert.equal(byPath.get('fonts.zip').matches[0].reason, 'Already unzipped into fonts');
  assert.equal(byPath.get('partial.zip').verdict, 'review');
  assert.equal(byPath.get('kit (1).zip').verdict, 'review');
  assert(!byPath.has('lonely.zip'));
});

test('installers: installed app is safe, no match is review', () => {
  assert.equal(byPath.get('Figma-124.5.dmg').verdict, 'safe');
  assert.equal(byPath.get('Figma-124.5.dmg').matches[0].reason, 'Installer for Figma, which is already installed');
  assert.equal(byPath.get('Unknown Thing.pkg').verdict, 'review');
});

test('app name matching', () => {
  const strength = (n) => matchInstalledApp(n, APPS)?.strength ?? null;
  for (const n of ['googlechrome', 'Google Chrome (2)', 'VSCode-darwin-universal', 'zoomusInstallerFull', 'Icon-Composer-1.1', 'CleanMyMacX', 'Highland-2.1.3']) {
    assert.equal(strength(n), 'strong', n);
  }
  for (const n of ['Highland-1.9', 'Pages Creator Studio', 'FigmaAgent']) assert.equal(strength(n), 'weak', n);
  for (const n of ['Blender-4.0-macos-arm64', 'installer', '1.2.3']) assert.equal(strength(n), null, n);
});

test('large unused: needs both size and idle time', () => {
  const r = rule('large-unused');
  assert.equal(r.evaluate(item('a.mov', { size: 6e8, days: 91 }), ctx).verdict, 'review');
  assert.equal(r.evaluate(item('a.mov', { size: 6e8, days: 89 }), ctx), null);
  assert.equal(r.evaluate(item('a.mov', { size: 5e8, days: 400 }), ctx), null);
});

test('stale: threshold, empty and unreadable folders', () => {
  const r = rule('stale');
  assert.equal(r.evaluate(item('a.txt', { days: 180 }), ctx).verdict, 'review');
  assert.equal(r.evaluate(item('a.txt', { days: 179 }), ctx), null);
  assert.equal(r.evaluate(item('d', { kind: 'folder', fileCount: 0, days: 400 }), ctx), null);
  assert.equal(r.evaluate(item('d', { kind: 'folder', incomplete: true, days: 400 }), ctx), null);
});

test('empty folders: outermost only, always review, and links count as content', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sweep-empty-'));
  try {
    for (const d of ['bare', 'nest/inner/deep', 'junk', 'linked', 'full/sub']) await mkdir(path.join(dir, d), { recursive: true });
    await writeFile(path.join(dir, 'junk/.DS_Store'), 'x');
    await symlink('/Applications', path.join(dir, 'linked/apps'));
    await writeFile(path.join(dir, 'full/a.txt'), 'a');
    const { findings } = classify(await scan(dir), { config: DEFAULTS, apps: [] });
    assert.deepEqual(findings.map((f) => [f.relPath, f.verdict, f.groupRule]).sort(), [
      ['bare', 'review', 'empty-folder'], ['full/sub', 'review', 'empty-folder'], ['junk', 'review', 'empty-folder'], ['nest', 'review', 'empty-folder'],
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true }); // only ever the temp fixture
  }
});

test('screenshots: by name or Spotlight flag, over 30 days, images and video only', () => {
  const r = rule('screenshot');
  assert.match(r.evaluate(item('Screenshot 2026-01-01.png', { days: 31 }), ctx).reason, /^Screenshot from 31 days/);
  assert.match(r.evaluate(item('Screen Recording 1.mov', { days: 40 }), ctx).reason, /^Screen recording/);
  assert.equal(r.evaluate(item('renamed.png', { days: 40, isScreenCapture: true }), ctx).verdict, 'review');
  const ignored = [item('Screenshot.png', { days: 30 }), item('Screenplay.pdf', { days: 99 }), item('New Recording 9.m4a', { days: 99 })];
  for (const i of ignored) assert.equal(r.evaluate(i, ctx), null, i.name);
});

const judge = (i, rules) => classify({ root: '/t', scannedAt: NOW, items: [i] }, { config: DEFAULTS, apps: APPS, rules }).findings[0];
const dupOf = (relPath) => ({ path: `/t/${relPath}`, relPath, name: path.basename(relPath) });

test('age alone does not overrule Safe, but is still shown', () => {
  for (const size of [1000, 6e8]) {
    const f = judge(item('a (1).pdf', { days: 200, size, duplicateOf: dupOf('a.pdf') }));
    assert.equal(f.verdict, 'safe');
    assert.equal(f.groupRule, 'duplicate');
    assert.equal(f.matches.at(-1).ruleId, 'stale');
  }
  assert.equal(judge(item('Figma.dmg', { days: 200 })).verdict, 'safe');
});

test('a copy in a different folder is review', () => {
  const f = judge(item('kit/a.pdf', { duplicateOf: dupOf('a.pdf') }));
  assert.equal(f.verdict, 'review');
  assert.equal(f.matches[0].reason, 'Identical copy of a.pdf in the main folder');
});

test('otherwise the most cautious verdict wins and every reason is kept', () => {
  const f = judge(item('Screenshot (1).png', { days: 40, duplicateOf: dupOf('Screenshot.png') }));
  assert.equal(f.verdict, 'review');
  assert.equal(f.groupRule, 'screenshot');
  assert.deepEqual(f.matches.map((m) => m.ruleId), ['duplicate', 'screenshot']);
});

test('stale folders hide their merely-stale contents, and bytes count once', () => {
  const folder = item('old', { kind: 'folder', size: 3000, days: 300 });
  const plain = item('old/a.txt', { days: 300 });
  const { findings } = classify({ root: '/t', scannedAt: NOW, items: [plain, folder] }, { config: DEFAULTS, apps: [] });
  assert.deepEqual(findings.map((f) => f.relPath), ['old']);
  const s = summarize([{ ...folder, verdict: 'review' }, { ...plain, verdict: 'safe' }], '/t');
  assert.deepEqual([s.totalSize, s.safe.size, s.review.size], [3000, 1000, 2000]);
});

test('config: overrides win and bad values are rejected', async () => {
  assert.equal((await loadConfig({ folder: '/tmp/x' }, '/nope.json')).folder, '/tmp/x');
  await assert.rejects(loadConfig({ maxDepth: NaN }, '/nope.json'), /maxDepth/);
});
