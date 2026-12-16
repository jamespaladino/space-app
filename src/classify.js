import path from 'node:path';
import { rules as allRules } from './rules/index.js';

export function classify(scan, { config, apps, rules = allRules }) {
  const folders = new Map();
  for (const item of scan.items) {
    if (item.kind !== 'folder' && item.kind !== 'project') continue;
    const dir = path.dirname(item.path);
    if (!folders.has(dir)) folders.set(dir, []);
    folders.get(dir).push(item);
  }
  const ctx = { config, apps, now: scan.scannedAt, foldersIn: (dir) => folders.get(dir) ?? [] };

  const flagged = new Map();
  for (const item of scan.items) {
    const matches = rules.flatMap((r) => {
      const m = r.evaluate(item, ctx);
      return m ? [{ ...m, ageOnly: Boolean(r.ageOnly) }] : [];
    });
    if (!matches.length) continue;
    // Most cautious verdict wins, except that age alone doesn't overrule Safe.
    const doubts = matches.some((m) => m.verdict === 'review' && !m.ageOnly);
    const verdict = !doubts && matches.some((m) => m.verdict === 'safe') ? 'safe' : 'review';
    // Listed under the first rule that justifies the final verdict.
    const groupRule = matches.find((m) => m.verdict === verdict).ruleId;
    flagged.set(item.path, { ...item, verdict, matches, groupRule });
  }

  const ancestors = function* (p) {
    for (let d = path.dirname(p); d.length > scan.root.length; d = path.dirname(d)) if (flagged.has(d)) yield flagged.get(d);
  };

  const findings = [];
  for (const f of flagged.values()) {
    const parents = [...ancestors(f.path)];
    // A whole folder is already listed as stale: don't repeat each file in it
    // unless another rule has something more specific to say.
    if (parents.length && f.matches.every((m) => m.ruleId === 'stale')) continue;
    // Only the outermost of nested empty folders.
    const isEmpty = (x) => x.matches.some((m) => m.ruleId === 'empty-folder');
    if (isEmpty(f) && parents.some(isEmpty)) continue;
    findings.push({ ...f, insideFlagged: parents[0]?.path ?? null });
  }
  findings.sort((a, b) => b.size - a.size);
  return { findings, summary: summarize(findings, scan.root) };
}

// Bytes are counted once even when a file and its parent folder are both listed.
export function summarize(findings, root) {
  const total = (list) => {
    const paths = new Set(list.map((f) => f.path));
    return list.reduce((sum, f) => {
      for (let d = path.dirname(f.path); d.length > root.length; d = path.dirname(d)) if (paths.has(d)) return sum;
      return sum + f.size;
    }, 0);
  };
  const safe = findings.filter((f) => f.verdict === 'safe');
  const totalSize = total(findings);
  const safeSize = total(safe);
  return {
    totalSize,
    safe: { count: safe.length, size: safeSize },
    review: { count: findings.length - safe.length, size: totalSize - safeSize },
  };
}
