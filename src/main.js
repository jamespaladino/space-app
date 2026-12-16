#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.js';
import { startServer } from './server.js';

const HELP = `Usage: npm start -- [folder] [options]

Scans a folder and opens the review page in your browser.

  --depth <n>   How many folder levels to list items from
  --port <n>    Port to use on 127.0.0.1
  --dry-run     Do everything except move files
  --no-open     Print the link without opening the browser
  --help        Show this message`;

async function main() {
  const { values: opts, positionals } = parseArgs({
    allowPositionals: true,
    options: { depth: { type: 'string' }, port: { type: 'string' }, 'no-open': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean' } },
  });
  if (opts.help) return console.log(HELP);
  if (positionals.length > 1) throw new Error('Give one folder only (quote paths that contain spaces).');
  const config = await loadConfig({ folder: positionals[0], maxDepth: opts.depth && Number(opts.depth), port: opts.port && Number(opts.port) });
  const server = await startServer(config, { dryRun: opts['dry-run'] });
  const note = opts['dry-run'] ? ' (dry run: nothing will be moved)' : '';
  console.log(`Sweep is reviewing ${config.folder}${note}\n\n  ${server.url}\n\nPress Ctrl+C to stop.`);
  if (!opts['no-open']) execFile('/usr/bin/open', [server.url], (err) => err && console.error('Could not open a browser; use the link above.'));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close().then(() => process.exit(0)));
}

main().catch((err) => {
  console.error(`Sweep: ${err.message}`);
  process.exitCode = 1;
});
