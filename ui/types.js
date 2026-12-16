// Sorts files into the types shown on the storage map.
const exts = (s) => new Set(s.split(' ').map((e) => `.${e}`));

const TYPES = [
  ['video', 'Videos', 'video', exts('mp4 mkv mov m4v avi webm wmv mpg mpeg flv ts')],
  ['unfinished', 'Unfinished downloads', 'download', exts('parts part crdownload download partial !qb')],
  ['image', 'Images', 'image', exts('jpg jpeg png gif webp heic heif avif tif tiff bmp svg ico icns raw cr2 nef arw dng')],
  ['design', 'Design files', 'pen-tool', exts('psd psb ai eps sketch fig indd xd afdesign afphoto stl blend')],
  ['document', 'Documents', 'file-text', exts('pdf doc docx odt pages rtf txt md xls xlsx csv numbers ppt pptx key epub mobi kfx azw3 highland fountain fdx template')],
  ['audio', 'Audio', 'music', exts('mp3 m4a wav aac flac aif aiff ogg')],
  ['archive', 'Archives', 'file-archive', exts('zip rar 7z tar tgz gz bz2 xz tar.gz tar.bz2 tar.xz tar.zst')],
  ['installer', 'Installers', 'package', exts('dmg pkg mpkg iso')],
  ['app', 'Apps', 'app-window', exts('app')],
  ['font', 'Fonts', 'type', exts('otf ttf ttc woff woff2 eot')],
  ['code', 'Code and web', 'code', exts('html htm css js mjs ts jsx tsx json xml yml yaml py rb go rs swift sh java c h cpp php sql')],
];
const OTHER = ['other', 'Other', 'file'];

const find = (item) => {
  if (item.kind === 'project') return TYPES.find(([id]) => id === 'code');
  return TYPES.find(([, , , set]) => set.has(item.ext)) ?? OTHER;
};

export const iconFor = (item) => (item.kind === 'folder' ? 'folder' : find(item)[2]);

/** Groups files by type, largest type first. Plain folders are skipped: their files are counted instead. */
export function groupByType(items) {
  const found = new Map();
  for (const item of items) {
    if (item.kind === 'folder') continue;
    const [id, title, icon] = find(item);
    if (!found.has(id)) found.set(id, { id, title, icon, items: [], size: 0 });
    const type = found.get(id);
    type.items.push(item);
    type.size += item.size;
  }
  const types = [...found.values()].sort((a, b) => b.size - a.size);
  for (const t of types) {
    const count = new Map();
    for (const i of t.items) count.set(i.ext, (count.get(i.ext) ?? 0) + 1);
    const common = [...count].filter(([e]) => e).sort((a, b) => b[1] - a[1]).map(([e]) => e);
    t.hint = common.slice(0, 4).join(', ') + (common.length > 4 ? ' and more' : '');
  }
  return types;
}
