import { daysSince, formatDuration } from '../format.js';

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.heic', '.tiff', '.gif', '.webp', '.pdf']);
const VIDEO = new Set(['.mov', '.mp4', '.m4v']);
const NAME = /^(screen[ _-]?shot|screen[ _-]?recording|cleanshot|simulator screen|scr-\d{8})/i;

export default {
  id: 'screenshot',
  title: 'Screenshots & screen recordings',
  evaluate(item, { config, now }) {
    const video = VIDEO.has(item.ext);
    if (item.kind !== 'file' || !(video || IMAGE.has(item.ext))) return null;
    if (!item.isScreenCapture && !NAME.test(item.name)) return null;
    const age = daysSince(item.createdAt, now);
    if (age <= config.screenshotAgeDays) return null;
    return { verdict: 'review', reason: `${video ? 'Screen recording' : 'Screenshot'} from ${formatDuration(age)} ago`, ruleId: this.id };
  },
};
