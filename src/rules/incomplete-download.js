import { formatDuration, daysSince } from '../format.js';

const EXTS = new Set(['.crdownload', '.part', '.download', '.partial']);

export default {
  id: 'incomplete-download',
  title: 'Incomplete downloads',
  evaluate(item, { config, now }) {
    if (!EXTS.has(item.ext) || item.kind === 'folder') return null;
    const changedAt = item.contentModifiedAt ?? item.modifiedAt;
    if (now - changedAt < config.incompleteActiveHours * 3_600_000) {
      return { verdict: 'review', reason: 'Unfinished download that changed recently, so it may still be downloading', ruleId: this.id };
    }
    return { verdict: 'safe', reason: `Unfinished download, untouched for ${formatDuration(daysSince(changedAt, now))}`, ruleId: this.id };
  },
};
