import { daysSince, formatDuration, formatSize } from '../format.js';

export default {
  id: 'large-unused',
  ageOnly: true, // being old never overrides another rule's Safe verdict
  title: 'Large & old files',
  evaluate(item, { config, now }) {
    if (item.kind !== 'file' && item.kind !== 'package') return null;
    const idle = daysSince(item.activeAt, now);
    if (item.size <= config.largeFileMB * 1e6 || idle < config.largeFileIdleDays) return null;
    return { verdict: 'review', reason: `Large file (${formatSize(item.size)}) not opened in ${formatDuration(idle)}`, ruleId: this.id };
  },
};
