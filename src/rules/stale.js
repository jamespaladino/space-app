import { daysSince, formatDuration } from '../format.js';

export default {
  id: 'stale',
  ageOnly: true, // being old never overrides another rule's Safe verdict
  title: 'Old files',
  evaluate(item, { config, now }) {
    // An unreadable part could hold something recent, so don't guess.
    if (item.fileCount === 0 || item.incomplete) return null;
    const idle = daysSince(item.activeAt, now);
    if (idle < config.staleIdleDays) return null;
    const what = item.kind === 'folder' || item.kind === 'project' ? 'Nothing inside opened' : 'Not opened';
    return { verdict: 'review', reason: `${what} in ${formatDuration(idle)}`, ruleId: this.id };
  },
};
