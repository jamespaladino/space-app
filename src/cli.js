#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { analyze } from './analyze.js';
import { loadConfig } from './config.js';
import { daysSince, formatDuration, formatSize } from './format.js';
import { rules } from './rules/index.js';

const HELP = `Usage: npm run scan -- [folder] [options]

Scans a folder and prints what could be cleaned up. Never changes the folder.

  --depth <n>   How many folder levels to list items from
  --limit <n>   Rows to show per group (default 15)
  --all         Show every row
  --json        Print the full result as JSON
  --help        Show this message`;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    depth: { type: 'string' }, limit: { type: 'string', default: '15' },
    all: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  },
});

// Filenames may contain control characters; don't let them drive the terminal.
const clean = (s) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
function fit(s, width) {
  const chars = [...clean(s)];
  if (chars.length <= width) return chars.join('').padEnd(width + chars.join('').length - chars.length);
  const tail = Math.floor(width / 3);
  return [...chars.slice(0, width - tail - 1), '…', ...chars.slice(-tail)].join('');
}

const LABELS = { walk: 'Looking at files', metadata: 'Reading last-opened dates', hash: 'Comparing same-size files' };
function progress({ phase, done, total }) {
  if (process.stderr.isTTY) process.stderr.write(`\r\x1b[K${LABELS[phase]}: ${done}${total ? ` / ${total}` : ''}`);
}

async function main() {
  if (opts.help) return console.log(HELP);
  if (positionals.length > 1) throw new Error('Give one folder only (quote paths that contain spaces).');
  const config = await loadConfig({ folder: positionals[0], maxDepth: opts.depth && Number(opts.depth) });
  const limit = opts.all ? Infinity : Number(opts.limit);
  if (!(limit > 0)) throw new Error('--limit must be a number above 0');

  const started = Date.now();
  const { scan: result, findings, summary } = await analyze(config, progress);
  if (process.stderr.isTTY) process.stderr.write('\r\x1b[K');

  if (opts.json) return console.log(JSON.stringify({ root: result.root, summary, findings, errors: result.errors }, null, 2));

  const now = result.scannedAt;
  console.log(`Scanned ${result.root}: ${result.fileCount} files, ${formatSize(result.totalSize)}, in ${((Date.now() - started) / 1000).toFixed(1)}s (nothing was changed)`);
  console.log(`Could recover ${formatSize(summary.totalSize)}:  SAFE ${summary.safe.count} items, ${formatSize(summary.safe.size)}  |  REVIEW ${summary.review.count} items, ${formatSize(summary.review.size)}`);

  for (const verdict of ['safe', 'review']) {
    for (const rule of rules) {
      const group = findings.filter((f) => f.verdict === verdict && f.groupRule === rule.id);
      if (!group.length) continue;
      console.log(`\n[${verdict.toUpperCase()}] ${rule.title} (${group.length}, ${formatSize(group.reduce((s, f) => s + f.size, 0))})`);
      console.log(`  ${fit('ITEM', 52)}  ${'SIZE'.padStart(8)}  ${fit('AGE', 10)}  WHY`);
      for (const f of group.slice(0, limit)) {
        const name = f.relPath + (f.kind === 'folder' || f.kind === 'project' ? '/' : '');
        const why = f.matches.map((m) => (m.verdict === verdict || m.ageOnly ? m.reason : `${m.reason} [${m.verdict}]`)).join('; ');
        console.log(`  ${fit(name, 52)}  ${formatSize(f.size).padStart(8)}  ${fit(formatDuration(daysSince(f.createdAt, now)), 10)}  ${clean(why)}`);
      }
      if (group.length > limit) console.log(`  … and ${group.length - limit} more (--all shows every row)`);
    }
  }
  if (result.errors.length) {
    console.log(`\nCould not read ${result.errors.length} item(s):`);
    for (const e of result.errors.slice(0, 10)) console.log(`  ${clean(e.path)} (${e.code})`);
  }
}

main().catch((err) => {
  console.error(`\nSweep: ${err.message}`);
  process.exitCode = 1;
});
