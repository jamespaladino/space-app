// Order decides which group an item is listed under when several rules match.
import incompleteDownload from './incomplete-download.js';
import duplicate from './duplicate.js';
import extractedArchive from './extracted-archive.js';
import installer from './installer.js';
import screenshot from './screenshot.js';
import largeUnused from './large-unused.js';
import stale from './stale.js';
import emptyFolder from './empty-folder.js';

export const rules = [incompleteDownload, duplicate, extractedArchive, installer, screenshot, largeUnused, stale, emptyFolder];
