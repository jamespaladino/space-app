import { movedItems, resolveSelection, searchItems } from './selection.js';
import { treemap } from './treemap.js';
import { groupByType, iconFor } from './types.js';

const $ = (id) => document.getElementById(id);
const token = location.hash.slice(1);
const PHASES = { walk: 'Looking at files', metadata: 'Reading last-opened dates', hash: 'Comparing files of the same size' };
const VERDICTS = [
  ['safe', 'Safe to remove'],
  ['review', 'Worth a review'],
];
const HINTS = {
  'safe/incomplete-download': 'Downloads that never finished',
  'review/incomplete-download': 'Changed recently, so may still be downloading',
  'safe/duplicate': 'Another copy is in the same folder',
  'review/duplicate': 'The other copy is in a different folder, so this one may belong to a set',
  'safe/extracted-archive': 'The unzipped folder is right beside each one',
  'review/extracted-archive': 'Probably unzipped, but the folder isn’t an exact match',
  'safe/installer': 'The app is already installed',
  'review/installer': 'No app that clearly matches is installed',
  'review/screenshot': 'Older ones you may be done with',
  'review/large-unused': 'Big files that have sat untouched',
  'review/stale': 'Files and folders you may have forgotten',
  'review/empty-folder': 'Nothing inside, but you may have made them on purpose',
};

const ICONS = {
  'incomplete-download': 'download',
  duplicate: 'copy',
  'review/duplicate': 'folders',
  'extracted-archive': 'file-archive',
  installer: 'package',
  screenshot: 'camera',
  'large-unused': 'hard-drive',
  stale: 'clock',
  'empty-folder': 'folder',
};

// The first order is what one click gives; clicking again flips it.
const SORT_HEADERS = [
  ['sort-size', 'Size', ['largest', 'smallest']],
  ['sort-age', 'Last used', ['least recent', 'most recent']],
];

let data = null;
let everything = []; // flagged items plus all other files
let selected = new Set();
let groups = new Map(); // key -> { key, section, title, items, button, box }
let types = new Map(); // the same shape, one per file type
let view = null; // 'overview', 'map', 'settings', 'detail' or 'done'
let done = null; // what the last removal did, for the 'done' page
let scanning = true; // the list is missing or out of date
let open = null; // the group or type being viewed in 'detail'
let shown = []; // its items that match the search
let rows = new Map(); // id -> { box, note }, for the open group only
let tiles = []; // { node, items } for each block on the map
const scrolls = { overview: 0, map: 0 };

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

async function api(method, route, body) {
  const res = await fetch(`/api/${route}`, {
    method,
    headers: { 'X-Sweep-Token': token, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  }).catch(() => {
    throw new Error('Sweep has stopped. Open it again to carry on.');
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
}

const plural = (n, word = 'item') => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

// Decimal units, to agree with Finder.
function size(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 999.5 && i < units.length - 1) {
    bytes /= 1000;
    i++;
  }
  return `${i === 0 || bytes >= 99.95 ? Math.round(bytes) : bytes.toFixed(1)} ${units[i]}`;
}

const setStat = (id, bytes, count) => $(id).replaceChildren(`${size(bytes)} `, el('small', { textContent: count }));

function age(ms) {
  const days = Math.max(0, Math.floor((data.scannedAt - ms) / 86_400_000));
  if (days < 1) return 'Today';
  if (days < 60) return plural(days, 'day');
  if (days < 730) return plural(Math.floor(days / 30.44), 'month');
  return plural(Math.floor(days / 365.25), 'year');
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 5000);
}

function showStatus(text, progress) {
  $('overview').hidden = $('detail').hidden = $('map-page').hidden = $('settings').hidden = $('done').hidden = $('actions').hidden = $('rescan').hidden = true;
  $('map-tip').hidden = true;
  view = null;
  markTab();
  $('status').hidden = false;
  $('status-text').textContent = text;
  $('status-bar').hidden = !progress;
  if (progress?.total) {
    $('status-bar').max = progress.total;
    $('status-bar').value = progress.done;
  } else $('status-bar').removeAttribute('value');
}

let polling = false;
async function poll() {
  polling = false;
  let state;
  try {
    state = await api('GET', 'state');
  } catch (err) {
    showStatus(err.message);
    return;
  }
  const folder = state.folder?.split('/').pop() || state.folder || '';
  $('folder-name').textContent = folder;
  $('choose').title = `${state.folder ?? ''}\nChoose another folder…`.trim();
  $('choose').ariaLabel = `${folder}, choose another folder`;
  $('folder-size').textContent = state.status === 'error' ? '' : 'Scanning…'; // the size, once ready
  $('rescan').disabled = false;
  scanning = state.status !== 'ready';
  if (!scanning) return showReview(state);
  if (state.status === 'error') {
    showStatus(state.message);
    $('rescan').hidden = false;
    return;
  }
  const p = state.progress;
  // The results stay up while Sweep looks at the folder again.
  if (view === 'done' && done) markTab();
  else showStatus(p ? `${PHASES[p.phase]}: ${p.done.toLocaleString()}${p.total ? ` of ${p.total.toLocaleString()}` : ''}` : 'Starting…', p ?? {});
  polling = true;
  setTimeout(poll, 200);
}

function makeRow(item) {
  const box = el('input', { type: 'checkbox', ariaLabel: `Select ${item.relPath}` });
  box.addEventListener('change', () => {
    if (box.checked) selected.add(item.id);
    else selected.delete(item.id);
    refresh();
  });
  const isFolder = item.kind === 'folder' || item.kind === 'project';
  const name = el('button', { type: 'button', className: 'name', textContent: item.name + (isFolder ? '/' : '') });
  name.addEventListener('click', () => api('POST', 'preview', { id: item.id }).catch((e) => toast(e.message)));
  const reveal = el('button', { type: 'button', className: 'reveal icon-button', title: 'Reveal in Finder', ariaLabel: `Reveal ${item.relPath} in Finder` }, icon('folder'));
  reveal.addEventListener('click', () => api('POST', 'reveal', { id: item.id }).catch((e) => toast(e.message)));

  const text = el('div', {}, name);
  const folder = item.relPath.slice(0, -item.name.length - 1);
  if (folder) text.append(el('div', { className: 'where', textContent: `in ${folder}` }));
  text.append(el('div', { className: 'why', textContent: item.reasons.join(' · ') }));
  const note = el('div', { className: 'included', hidden: true });
  text.append(note);

  rows.set(item.id, { box, note });
  const row = el('li', { className: 'row' }, box, text,
    el('span', { className: 'num age', textContent: age(item.lastUsedAt) }),
    el('span', { className: 'num size', textContent: size(item.size) }),
    reveal);
  name.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && peek(item, row, e.clientX));
  name.addEventListener('pointerleave', () => hidePeek(120));
  name.addEventListener('focus', () => name.matches(':focus-visible') && peek(item, row));
  name.addEventListener('blur', () => hidePeek());
  return row;
}

let peekTimers = [];
let peeking = null; // { id, abort } for the item in the hover card
const peeked = new Map(); // id -> { url, info }, the most recent ones

function forgetPeeks(keep = 0) {
  for (const [id, { url }] of peeked) {
    if (peeked.size <= keep) break;
    if (url) URL.revokeObjectURL(url);
    peeked.delete(id);
  }
}

const clock = (seconds) => {
  const s = Math.round(seconds);
  const two = (n) => String(n).padStart(2, '0');
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};

function drawPeek(item, { url, info }) {
  const date = (ms) => new Date(ms).toLocaleDateString([], { dateStyle: 'medium' });
  $('peek-picture').replaceChildren(url ? el('img', { src: url, alt: '' }) : icon(iconFor(item)));
  $('peek-name').textContent = item.name;
  $('peek-kind').textContent = [info?.kind, size(item.size)].filter(Boolean).join(' · ');
  const facts = [
    ['Created', date(item.createdAt)], ['Modified', date(item.modifiedAt)], ['Last used', date(item.lastUsedAt)],
    ['Dimensions', info?.width && info.height && `${info.width} × ${info.height}`], ['Duration', info?.duration && clock(info.duration)],
  ];
  $('peek-facts').replaceChildren(...facts.filter(([, v]) => v).map(([k, v]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: v }))));
  keepPeekInView();
}

// The card grows as details arrive, so this runs after each change to it.
let peekTop = 0;
function keepPeekInView() {
  const card = $('peek');
  card.style.top = `${Math.max(12, Math.min(peekTop, innerHeight - card.offsetHeight - 12))}px`;
}

function hidePeek(delay = 0) {
  peekTimers.forEach(clearTimeout);
  const hide = () => {
    peeking?.abort.abort();
    peeking = null;
    $('peek').hidden = true;
  };
  if (!delay) return hide();
  peekTimers = [setTimeout(hide, delay)]; // long enough to reach the next row
}

// A card about the item beside the pointer, or beside its name when using the keyboard.
function peek(item, row, x) {
  const soon = !$('peek').hidden; // already reading cards, so don't make them wait again
  hidePeek(soon ? 120 : 0);
  peekTimers.forEach(clearTimeout);
  const show = () => {
    const card = $('peek');
    card.hidden = false;
    const at = row.getBoundingClientRect();
    const start = x ?? row.querySelector('.name').getBoundingClientRect().right;
    const right = start + 24;
    const fits = right + card.offsetWidth <= innerWidth - 12;
    card.style.left = `${Math.max(12, fits ? right : start - 24 - card.offsetWidth)}px`;
    peekTop = at.top - 8;
    keepPeekInView();
  };
  // Loading starts before the card shows, so the picture is usually there already.
  peekTimers = [setTimeout(() => loadPeek(item), 60), setTimeout(show, soon ? 70 : 350)];
}

async function loadPeek(item) {
  peeking?.abort.abort();
  const abort = new AbortController();
  peeking = { id: item.id, abort };
  const known = peeked.get(item.id);
  if (known) return drawPeek(item, known);
  const found = {};
  drawPeek(item, found);
  const ask = (route) => fetch(`/api/${route}`, { method: 'POST', headers: { 'X-Sweep-Token': token }, body: JSON.stringify({ id: item.id }), signal: abort.signal });
  const show = () => !abort.signal.aborted && drawPeek(item, found);
  await Promise.all([
    ask('details').then(async (r) => { if (r.ok) found.info = await r.json(); show(); }).catch(() => {}),
    ask('thumbnail').then(async (r) => { found.url = r.status === 200 ? URL.createObjectURL(await r.blob()) : null; show(); }).catch(() => { found.url = null; show(); }),
  ]);
  if (abort.signal.aborted) return found.url && URL.revokeObjectURL(found.url);
  peeked.set(item.id, found);
  forgetPeeks(100);
}

function makeCategory(group) {
  group.button = el('button', { type: 'button', className: 'category' },
    el('span', { className: 'icon' }, icon(group.icon)),
    el('div', { className: 'text' }, el('h3', { textContent: group.title }), el('div', { className: 'hint', textContent: group.hint })),
    el('span', { className: 'num size', textContent: size(group.size) }),
    el('span', { className: 'chevron' }, icon('chevron-right')));
  group.button.addEventListener('click', () => {
    goTo(group.key);
  });
  group.box = el('input', { type: 'checkbox', ariaLabel: `Select all: ${group.title} (${group.section})` });
  group.box.addEventListener('change', () => selectItems(group.items, group.box.checked));
  // The label widens the click target, so a near miss doesn't open the category.
  return el('div', { className: 'category-row' }, el('label', {}, group.box), group.button);
}

const makeHead = (label) => el('div', { className: 'category-head' },
  el('span', { textContent: label }),
  el('span', { className: 'num', textContent: 'Size' }));

function showReview(state) {
  // Rescanning the same folder keeps your ticks. Above all, a Safe item you
  // unticked must not quietly become ticked again.
  const sameFolder = data?.folder === state.folder;
  const before = new Map(sameFolder ? everything.map((i) => [i.relPath, { verdict: i.verdict, on: selected.has(i.id) }]) : []);
  data = state;
  forgetPeeks(); // ids change with every scan
  everything = [...data.items, ...data.files];
  const startsTicked = (i) => {
    const was = before.get(i.relPath);
    if (!was) return i.verdict === 'safe';
    return was.on && (i.verdict === 'safe' || was.verdict === i.verdict);
  };
  selected = new Set(everything.filter(startsTicked).map((i) => i.id));
  $('dry-run').hidden = !data.dryRun;
  groups = new Map();
  const { summary } = data;
  for (const v of ['safe', 'review']) setStat(`sum-${v}`, summary[v].size, plural(summary[v].count));
  $('folder-size').textContent = size(data.totalSize);
  setStat('scan-total', data.totalSize, plural(data.fileCount, 'file'));
  $('scan-unread').hidden = !data.unreadable.length;
  $('scan-unread').textContent = `${plural(data.unreadable.length)} could not be read`;

  $('categories').replaceChildren();
  for (const [verdict, title] of VERDICTS) {
    const list = el('div', { className: 'categories' });
    const head = makeHead('Category');
    for (const g of data.groups) {
      const items = data.items.filter((i) => i.verdict === verdict && i.group === g.id);
      if (!items.length) continue;
      const key = `${verdict}/${g.id}`;
      const group = { key, section: title, title: g.title, hint: HINTS[key] ?? '', icon: ICONS[key] ?? ICONS[g.id], items, size: items.reduce((s, i) => s + i.size, 0) };
      groups.set(key, group);
      list.append(makeCategory(group));
    }
    if (list.children.length) {
      list.prepend(head);
      $('categories').append(el('section', { className: 'verdict' }, el('h2', {}, title, el('small', { textContent: size(data.summary[verdict].size) })), list));
    }
  }
  if (!data.items.length) $('categories').append(el('p', { textContent: 'Nothing to clean up. This folder looks tidy.' }));

  types = new Map(groupByType(everything).map((t) => [`type/${t.id}`, { ...t, key: `type/${t.id}`, section: 'File type' }]));
  $('type-list').replaceChildren(makeHead('File type'), ...[...types.values()].map(makeCategory));
  const missing = data.totalSize - [...types.values()].reduce((s, t) => s + t.size, 0);
  $('map-note').hidden = missing < 1e6;
  $('map-note').textContent = `Not shown: ${size(missing)} in deeply nested folders.`;

  if (done && !done.after) done.after = { size: data.totalSize, files: data.fileCount, review: summary.review };
  $('status').hidden = true;
  showView(history.state?.group); // a reload stays on the category you were in
}

// Same URL, so the access key after '#' stays put and Back works.
function goTo(key) {
  if (view in scrolls) scrolls[view] = scrollY;
  history.pushState({ group: key }, '');
  showView(key);
}

// The header shows which of the two main views you are in, also on their inner pages.
function markTab() {
  const current = view === 'detail' ? (types.has(open.key) ? 'map' : 'overview') : view;
  for (const page of ['overview', 'map', 'settings']) {
    const button = $(`show-${page}`);
    button.disabled = !view || scanning; // nothing to show yet
    if (page === current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('done-close').disabled = scanning;
}

function showView(key) {
  const previous = open;
  const cameFrom = view;
  open = groups.get(key) ?? types.get(key) ?? null;
  view = open ? 'detail' : ['map', 'settings'].includes(key) || (key === 'done' && done) ? key : 'overview';
  markTab();
  $('overview').hidden = view !== 'overview';
  $('map-page').hidden = view !== 'map';
  $('settings').hidden = view !== 'settings';
  $('done').hidden = view !== 'done';
  $('rescan').hidden = !['overview', 'map'].includes(view);
  $('detail').hidden = view !== 'detail';
  $('map-tip').hidden = true;
  rows = new Map();
  $('rows').replaceChildren();
  $('search').value = '';
  shown = open?.items ?? [];
  if (open) {
    $('back-label').textContent = types.has(key) ? 'Storage' : 'Overview';
    $('back').ariaLabel = `Back to ${$('back-label').textContent}`;
    $('detail-title').textContent = open.title;
    $('rows').append(...open.items.map(makeRow));
    sortRows();
  }
  hidePeek();
  if (view === 'map') drawMap();
  refresh();

  if (view === 'done') {
    drawDone();
    if (cameFrom !== 'done') {
      scrollTo(0, 0);
      $('done-title').focus({ preventScroll: true });
    }
  } else if (view === 'settings') {
    scrollTo(0, 0);
    $('settings-title').focus({ preventScroll: true });
    showSettings();
  } else if (view === 'detail') {
    scrollTo(0, 0);
    $('detail-title').focus({ preventScroll: true });
  } else if (cameFrom && cameFrom !== view) {
    const siblings = view === 'map' ? types : groups;
    const button = siblings.get(previous?.key)?.button;
    scrollTo(0, scrolls[view]);
    if (!document.activeElement.closest('header')) button?.focus({ preventScroll: true });
  }
}

const place = (node, r, gap) => {
  Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${Math.max(1, r.w - gap)}px`, height: `${Math.max(1, r.h - gap)}px` });
  return node;
};

// The map is drawn for the mouse. Keyboard and screen-reader users get the same
// files through the list below it, so blocks stay out of the tab order.
function drawMap() {
  const map = $('map');
  const { clientWidth: width, clientHeight: height } = map;
  tiles = [];
  const all = [...types.values()];
  const areaPerByte = (width * height) / Math.max(1, all.reduce((s, t) => s + t.size, 0));
  const block = (className, label, detail, tile) => {
    const node = el('button', { type: 'button', className, tabIndex: -1 });
    if (label) node.append(el('span', { className: 'tile-name', textContent: label }));
    if (detail) node.append(el('span', { className: 'tile-size', textContent: detail }));
    tiles.push({ node, ...tile });
    return node;
  };
  const nodes = [];
  treemap(all.map((t) => t.size), 0, 0, width, height).forEach((r, i) => {
    const type = all[i];
    if (r.w < 3 || r.h < 3) return; // still in the list below
    const opens = { items: type.items, type, tip: [type.title, `${size(type.size)}, ${plural(type.items.length)}`, 'Click to open'] };
    if (r.w < 90 || r.h < 60) {
      nodes.push(place(block('tile', r.w >= 60 && r.h >= 24 && type.title, null, opens), r, 4));
      return;
    }
    nodes.push(place(block('tile-head', type.title, size(type.size), opens), { ...r, h: 26 }, 4));

    const sorted = type.items.toSorted((a, b) => b.size - a.size);
    let shown = sorted.findIndex((f, n) => f.size * areaPerByte < 150 || n >= 150);
    if (shown < 0 || shown === sorted.length - 1) shown = sorted.length;
    const rest = sorted.slice(shown);
    const restSize = rest.reduce((s, f) => s + f.size, 0);
    const sizes = [...sorted.slice(0, shown).map((f) => f.size), ...(rest.length ? [restSize] : [])];
    treemap(sizes, r.x, r.y + 24, r.w - 2, r.h - 26).forEach((q, n) => {
      if (q.w < 1 || q.h < 1) return;
      const roomy = q.w >= 70 && q.h >= 24;
      const file = n < shown ? sorted[n] : null;
      const tile = file
        ? { items: [file], file, tip: [file.name, size(file.size), file.relPath === file.name ? '' : `in ${file.relPath.slice(0, -file.name.length - 1)}`, file.reasons.join(' · ')] }
        : { items: rest, type, tip: [`${plural(rest.length, 'smaller file')}`, size(restSize), 'Click to open'] };
      const label = file ? file.name : `${rest.length.toLocaleString()} smaller`;
      nodes.push(place(block('tile', roomy && label, roomy && q.h >= 44 && size(file ? file.size : restSize), tile), q, 2));
    });
  });
  map.replaceChildren(...nodes);
}

function drawDone() {
  const { result: r, moved, before, after } = done;
  const left = r.skipped.length + r.notAttempted;
  $('done-title').textContent = r.dryRun ? 'Dry run complete' : left ? 'Partly done' : 'All done';
  $('done-note').textContent = r.dryRun ? 'Nothing was changed.' : 'Space is only freed when Trash is emptied.';
  $('done-label').textContent = r.dryRun ? 'Would be moved to Trash' : 'Moved to Trash';
  setStat('done-moved', r.movedSize, plural(r.moved));

  const stats = $('done').querySelector('.stats');
  stats.classList.toggle('only-main', r.dryRun); // the folder is as it was
  setStat('done-before', before.size, plural(before.files, 'file'));
  if (after) {
    const less = Math.round((1 - after.size / Math.max(1, before.size)) * 100);
    setStat('done-after', after.size, less > 0 ? `${less}% smaller` : plural(after.files, 'file'));
    setStat('done-review', after.review.size, plural(after.review.count));
  } else for (const id of ['done-after', 'done-review']) $(id).replaceChildren(el('small', { textContent: 'Checking…' }));

  const problem = [r.error, r.notAttempted && `${plural(r.notAttempted)} not attempted.`].filter(Boolean).join(' ');
  $('done-error').hidden = !problem;
  $('done-error').textContent = problem;
  $('done-left').hidden = !r.skipped.length;
  $('done-left').querySelector('small').textContent = plural(r.skipped.length);
  $('done-left').querySelector('ul').replaceChildren(...r.skipped.map((s) => el('li', {}, el('div', { textContent: s.relPath }), el('div', { className: 'where', textContent: s.why }))));

  $('done-what').textContent = r.dryRun ? 'What would go' : 'What was removed';
  const folders = moved.filter((i) => i.kind === 'folder');
  const kinds = groupByType(moved);
  if (folders.length) kinds.push({ title: 'Folders', icon: 'folder', items: folders, size: folders.reduce((s, i) => s + i.size, 0) });
  $('done-types').replaceChildren(makeHead('File type'), ...kinds.sort((a, b) => b.size - a.size).map((k) => el('div', { className: 'category' },
    el('span', { className: 'icon' }, icon(k.icon)),
    el('div', {}, el('h3', { textContent: k.title }), el('div', { className: 'hint', textContent: plural(k.items.length) })),
    el('span', { className: 'num size', textContent: size(k.size) }))));
}

const everyLabel = (days) => (!days ? 'Never' : days === 7 ? 'Every week' : days === 14 ? 'Every 2 weeks' : `Every ${days} days`);

let settings = null; // as last saved
function drawSettings(s) {
  settings = s;
  document.documentElement.dataset.appearance = $('appearance').value = s.appearance;
  $('schedule').replaceChildren(...s.options.map((days) => el('option', { value: days, textContent: everyLabel(days), disabled: days > 0 && !s.hasApp })));
  $('schedule').value = s.every;
  if (!s.hasApp) $('schedule-hint').textContent = 'This needs the Sweep app. Install it with: npm run install-app';
}

async function showSettings() {
  try {
    drawSettings(await api('GET', 'settings'));
  } catch (err) {
    toast(err.message);
  }
}

async function saveSettings(change) {
  try {
    drawSettings(await api('POST', 'settings', change));
  } catch (err) {
    drawSettings(settings); // show what is really set
    toast(err.message);
  }
}

// Tells Sweep this page is open. The app quits a while after the last one closes.
async function stayConnected() {
  for (;;) {
    const res = await fetch('/api/page', { headers: { 'X-Sweep-Token': token } }).catch(() => null);
    if (!res?.ok) return;
    await res.body.pipeTo(new WritableStream()).catch(() => {});
    await new Promise((r) => setTimeout(r, 1000));
  }
}

function showNotice(text, list = []) {
  $('notice-text').textContent = text;
  $('notice-list').replaceChildren(...list.map((s) => el('li', { textContent: `${s.relPath}: ${s.why}` })));
  $('notice').hidden = false;
}

let moving = false;
function setMoving(on) {
  moving = on;
  $('cancel').disabled = $('confirm-move').disabled = on;
  $('confirm-progress').hidden = !on;
}

async function moveSelected() {
  setMoving(true);
  try {
    const { moving: going } = refresh();
    const before = { size: data.totalSize, files: data.fileCount };
    await api('POST', 'trash', { ids: going.map((i) => i.id) });
    let job;
    while ((job = await api('GET', 'trash')).status === 'running') {
      $('confirm-progress').max = job.total;
      $('confirm-progress').value = job.done;
      await new Promise((r) => setTimeout(r, 200));
    }
    if (job.status === 'error') throw new Error(job.message);
    const r = job.result;
    if (r.moved) {
      $('notice').hidden = true;
      done = { result: r, moved: movedItems(going, r), before, after: null };
      scanning = !r.dryRun; // the server rescans after a move
      goTo('done');
    } else showNotice(['Nothing was moved.', r.error].filter(Boolean).join(' '), r.skipped);
  } catch (err) {
    showNotice(err.message);
  } finally {
    setMoving(false);
    $('confirm').close();
    scrollTo(0, 0);
    if (view === 'done') $('done-title').focus({ preventScroll: true }); // closing the dialog took it away
    if (!data.dryRun && !polling) poll();
  }
}

function sortRows() {
  const by = {
    largest: (a, b) => b.size - a.size,
    smallest: (a, b) => a.size - b.size,
    'least recent': (a, b) => a.lastUsedAt - b.lastUsedAt,
    'most recent': (a, b) => b.lastUsedAt - a.lastUsedAt,
  }[$('sort').value];
  $('rows').append(...open.items.toSorted(by).map((i) => rows.get(i.id).box.parentElement));
  for (const [id, label, orders] of SORT_HEADERS) {
    const at = orders.indexOf($('sort').value);
    const next = orders[at === 0 ? 1 : 0];
    $(id).textContent = at < 0 ? label : `${'↓↑'[at]} ${label}`;
    $(id).classList.toggle('on', at >= 0);
    $(id).title = `Sort ${next} first`;
    $(id).ariaLabel = `${label}${at < 0 ? '' : `, sorted ${orders[at]} first`}. Sort ${next} first`;
  }
}

function selectItems(items, on) {
  for (const i of items) on ? selected.add(i.id) : selected.delete(i.id);
  refresh();
}

function refresh() {
  const sel = resolveSelection(everything, selected);
  for (const [id, { box, note }] of rows) {
    const folder = sel.covered.get(id);
    box.checked = Boolean(folder) || selected.has(id);
    box.disabled = Boolean(folder);
    note.hidden = !folder;
    if (folder) note.textContent = `Included with ${folder}`;
  }
  const isGoing = (i) => selected.has(i.id) || sel.covered.has(i.id);
  const setBox = (box, items) => {
    const n = items.filter(isGoing).length;
    box.checked = n > 0 && n === items.length;
    box.indeterminate = n > 0 && n < items.length;
    box.disabled = items.every((i) => sel.covered.has(i.id)); // all going with ticked folders
  };
  for (const g of [...groups.values(), ...types.values()]) {
    const n = g.items.filter(isGoing).length;
    const text = n === 0 ? 'None selected' : n === g.items.length ? 'All selected' : `${n.toLocaleString()} of ${g.items.length.toLocaleString()} selected`;
    g.button.ariaLabel = `${g.title}. ${g.hint}. ${plural(g.items.length)}, ${size(g.size)}. ${text}.`;
    setBox(g.box, g.items);
  }
  if (open) {
    setBox($('all'), shown); // "Select all" never touches rows the search has hidden
    $('detail-count').textContent = `${plural(shown.length)}, ${size(shown.reduce((s, i) => s + i.size, 0))}`;
    $('no-match').hidden = shown.length > 0;
  }
  if (view === 'map') {
    for (const { node, items } of tiles) {
      const going = items.filter(isGoing);
      const n = going.length;
      node.classList.toggle('on', n === items.length);
      node.classList.toggle('part', n > 0 && n < items.length);
      // Fill a shared block only as far as the selected share of its size.
      const share = going.reduce((s, i) => s + i.size, 0) / Math.max(1, items.reduce((s, i) => s + i.size, 0));
      node.style.setProperty('--share', `${Math.max(3, share * 100)}%`);
    }
  }
  const n = sel.moving.length;
  $('selection').textContent = n ? `${n.toLocaleString()} selected · ${size(sel.size)}` : '';
  setStat('sum-selected', sel.size, plural(n));
  $('move').disabled = n === 0;
  $('actions').hidden = n === 0 || !view || ['settings', 'done'].includes(view);
  return sel;
}

addEventListener('popstate', (e) => {
  if (data && !scanning) showView(e.state?.group);
});
$('back').addEventListener('click', () => history.back());
$('all').addEventListener('change', () => selectItems(shown, $('all').checked));
$('search').addEventListener('input', () => {
  hidePeek();
  shown = searchItems(open.items, $('search').value);
  const visible = new Set(shown.map((i) => i.id));
  for (const [id, { box }] of rows) box.parentElement.hidden = !visible.has(id);
  refresh();
});
$('sort').addEventListener('change', sortRows);
for (const [id, , orders] of SORT_HEADERS) {
  $(id).addEventListener('click', () => {
    $('sort').value = orders[$('sort').value === orders[0] ? 1 : 0];
    sortRows();
  });
}
$('rescan').addEventListener('click', async () => {
  $('rescan').disabled = true;
  try {
    await api('POST', 'scan');
    poll();
  } catch (err) {
    $('rescan').disabled = false;
    toast(err.message);
  }
});
$('choose').addEventListener('click', async () => {
  $('choose').disabled = true;
  try {
    const { changed } = await api('POST', 'choose-folder');
    if (changed) {
      $('notice').hidden = true;
      done = null;
      history.replaceState(null, ''); // a new folder starts on the overview
      scrolls.overview = scrolls.map = 0;
      if (!polling) poll();
    }
  } catch (err) {
    toast(err.message);
  } finally {
    $('choose').disabled = false;
  }
});
$('appearance').addEventListener('change', () => saveSettings({ appearance: $('appearance').value }));
$('schedule').addEventListener('change', () => saveSettings({ every: Number($('schedule').value) }));
// A closed section of the confirmation, listing the items that deserve a second look.
function listToReview(id, items) {
  const section = $(id);
  section.hidden = !items.length;
  section.open = false;
  section.querySelector('summary small').textContent = plural(items.length);
  section.querySelector('summary .num').textContent = size(items.reduce((s, i) => s + i.size, 0));
  section.querySelector('ul').replaceChildren(...[...items].sort((a, b) => b.size - a.size).map((i) => {
    const folder = i.relPath.slice(0, -i.name.length - 1);
    return el('li', {},
      el('div', {}, el('div', { textContent: i.name }), ...(folder ? [el('div', { className: 'where', textContent: `in ${folder}` })] : [])),
      el('span', { className: 'num', textContent: size(i.size) }));
  }));
}
$('move').addEventListener('click', () => {
  const sel = refresh();
  $('confirm-title').textContent = `Move ${plural(sel.moving.length)} (${size(sel.size)}) to the Trash?`;
  $('confirm-note').textContent = data.dryRun
    ? 'This is a dry run. Sweep will check each item, but nothing will be moved.'
    : 'You can put them back from the Trash. Space is only freed when Trash is emptied.';
  $('confirm-move').textContent = data.dryRun ? 'Check items' : 'Move to Trash';
  const unsuggested = sel.moving.filter((i) => !i.verdict);
  listToReview('confirm-unsuggested', unsuggested);
  listToReview('confirm-last', sel.lastCopies);
  const notes = [unsuggested.length && 'items that weren’t suggested', sel.lastCopies.length && 'files with no other copy'].filter(Boolean);
  $('confirm-info').hidden = !notes.length;
  $('confirm-info').querySelector('span').textContent = `This includes ${notes.join(', and ')}.`;
  $('confirm').showModal();
});
$('cancel').addEventListener('click', () => $('confirm').close());
$('confirm').addEventListener('cancel', (e) => moving && e.preventDefault()); // Esc
$('confirm-move').addEventListener('click', moveSelected);
$('done-close').addEventListener('click', () => goTo('overview'));
$('notice-close').addEventListener('click', () => ($('notice').hidden = true));
for (const page of ['overview', 'map', 'settings']) {
  $(`show-${page}`).addEventListener('click', () => {
    if (view && view !== page) goTo(page); // no view yet while scanning
  });
}

const tileAt = (e) => {
  const node = e.target.closest('button');
  return tiles.find((t) => t.node === node);
};
$('map').addEventListener('click', (e) => {
  const tile = tileAt(e);
  if (!tile) return;
  if (tile.type) return goTo(tile.type.key);
  const { id, relPath } = tile.file;
  const folder = resolveSelection(everything, selected).covered.get(id);
  if (folder) return toast(`Already included with the folder ${folder}. Untick that folder to keep ${relPath}.`);
  selected.has(id) ? selected.delete(id) : selected.add(id);
  refresh();
});
$('map').addEventListener('pointermove', (e) => {
  const tile = tileAt(e);
  const tip = $('map-tip');
  tip.hidden = !tile;
  if (!tile) return;
  const [title, ...lines] = tile.tip;
  tip.replaceChildren(el('strong', { textContent: title }), ...lines.filter(Boolean).map((t) => el('div', { textContent: t })));
  tip.style.left = `${Math.max(8, Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8))}px`;
  tip.style.top = `${e.clientY + 18 + tip.offsetHeight > innerHeight ? e.clientY - tip.offsetHeight - 10 : e.clientY + 18}px`;
});
$('map').addEventListener('pointerleave', () => ($('map-tip').hidden = true));
// Anything that moves or replaces the rows takes the card away.
addEventListener('scroll', () => {
  hidePeek();
  document.documentElement.classList.toggle('scrolled', scrollY > 4);
}, { passive: true });
addEventListener('pointerdown', () => hidePeek());
addEventListener('keydown', (e) => e.key === 'Escape' && hidePeek());
let mapWidth = 0;
new ResizeObserver(([entry]) => {
  const width = Math.round(entry.contentRect.width);
  if (view !== 'map' || width === mapWidth) return;
  mapWidth = width;
  drawMap();
  refresh();
}).observe($('map'));

poll();
stayConnected();
