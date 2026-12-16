import { resolveSelection, searchItems } from './selection.js';
import { treemap } from './treemap.js';
import { groupByType } from './types.js';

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
let view = null; // 'overview', 'map', 'removed', 'settings' or 'detail'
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
  $('overview').hidden = $('detail').hidden = $('map-page').hidden = $('removed').hidden = $('settings').hidden = $('actions').hidden = true;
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
  $('rescan').disabled = !['ready', 'error'].includes(state.status);
  if (state.status === 'ready') return showReview(state);
  if (state.status === 'error') return showStatus(state.message);
  const p = state.progress;
  showStatus(p ? `${PHASES[p.phase]}: ${p.done.toLocaleString()}${p.total ? ` of ${p.total.toLocaleString()}` : ''}` : 'Starting…', p ?? {});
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
  const name = el('button', { type: 'button', className: 'name', title: 'Quick Look', textContent: item.name + (isFolder ? '/' : '') });
  name.addEventListener('click', () => api('POST', 'preview', { id: item.id }).catch((e) => toast(e.message)));
  const reveal = el('button', { type: 'button', className: 'reveal icon-button', title: 'Reveal in Finder', ariaLabel: `Reveal ${item.relPath} in Finder` }, icon('folder-open'));
  reveal.addEventListener('click', () => api('POST', 'reveal', { id: item.id }).catch((e) => toast(e.message)));

  const text = el('div', {}, name);
  const folder = item.relPath.slice(0, -item.name.length - 1);
  if (folder) text.append(el('div', { className: 'where', textContent: `in ${folder}` }));
  text.append(el('div', { className: 'why', textContent: item.reasons.join(' · ') }));
  const note = el('div', { className: 'included', hidden: true });
  text.append(note);

  const date = (ms) => new Date(ms).toLocaleDateString();
  rows.set(item.id, { box, note });
  return el('li', { className: 'row' }, box, text,
    el('span', { className: 'num age', title: `Last opened, added or changed ${date(item.lastUsedAt)}\nCreated ${date(item.createdAt)}`, textContent: age(item.lastUsedAt) }),
    el('span', { className: 'num size', textContent: size(item.size) }),
    reveal);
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
  for (const page of ['overview', 'map', 'removed', 'settings']) {
    const button = $(`show-${page}`);
    button.disabled = !view; // nothing to show while scanning
    if (page === current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function showView(key) {
  const previous = open;
  const cameFrom = view;
  open = groups.get(key) ?? types.get(key) ?? null;
  view = open ? 'detail' : ['map', 'removed', 'settings'].includes(key) ? key : 'overview';
  markTab();
  $('overview').hidden = view !== 'overview';
  $('map-page').hidden = view !== 'map';
  $('removed').hidden = view !== 'removed';
  $('settings').hidden = view !== 'settings';
  $('detail').hidden = view !== 'detail';
  $('map-tip').hidden = true;
  rows = new Map();
  $('rows').replaceChildren();
  $('search').value = '';
  shown = open?.items ?? [];
  if (open) {
    $('back-label').textContent = types.has(key) ? 'Storage' : 'Overview';
    $('detail-title').textContent = open.title;
    $('detail-hint').textContent = open.hint;
    $('rows').append(...open.items.map(makeRow));
    sortRows();
  }
  if (view === 'map') drawMap();
  refresh();

  if (view === 'removed') {
    scrollTo(0, 0);
    showRemoved();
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

async function showRemoved() {
  $('removed-title').focus({ preventScroll: true });
  $('removed-list').hidden = true;
  $('removed-empty').hidden = false;
  $('removed-empty').textContent = 'Loading…';
  try {
    const { entries } = await api('GET', 'removed');
    $('removed-empty').textContent = 'Nothing yet. Items you move to the Trash with Sweep are listed here.';
    $('removed-empty').hidden = entries.length > 0;
    $('removed-list').hidden = !entries.length;
    $('removed-rows').replaceChildren(...entries.map((e) => {
      const cut = e.originalPath.lastIndexOf('/');
      return el('li', { className: 'row' },
        el('div', {},
          el('div', { className: 'name', textContent: e.originalPath.slice(cut + 1) }),
          el('div', { className: 'where', textContent: `from ${e.originalPath.slice(0, cut)}` }),
          el('div', { className: 'why', textContent: e.reason })),
        el('span', { className: 'num age', textContent: new Date(e.timestamp).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) }),
        el('span', { className: 'num size', textContent: size(e.size) }));
    }));
  } catch (err) {
    $('removed-empty').textContent = err.message;
  }
}

const everyLabel = (days) => (!days ? 'Never' : days === 7 ? 'Every week' : days === 14 ? 'Every 2 weeks' : `Every ${days} days`);

function drawSchedule(s) {
  const hadFocus = $('schedule').contains(document.activeElement);
  $('schedule-options').replaceChildren(...s.options.map((days) => {
    const input = el('input', { type: 'radio', name: 'every', checked: days === s.every, disabled: days > 0 && !s.hasApp });
    input.addEventListener('change', () => saveSchedule(days, s));
    return el('label', { className: 'option' }, input, el('span', { textContent: everyLabel(days) }));
  }));
  if (!s.hasApp) $('schedule-hint').textContent = 'This needs the Sweep app. Install it with: npm run install-app';
  if (hadFocus) $('schedule-options').querySelector(':checked')?.focus();
}

async function showSettings() {
  try {
    drawSchedule(await api('GET', 'settings'));
  } catch (err) {
    toast(err.message);
  }
}

async function saveSchedule(every, before) {
  try {
    drawSchedule(await api('POST', 'settings', { every }));
  } catch (err) {
    drawSchedule(before); // show what is really set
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
    await api('POST', 'trash', { ids: refresh().moving.map((i) => i.id) });
    let job;
    while ((job = await api('GET', 'trash')).status === 'running') {
      $('confirm-progress').max = job.total;
      $('confirm-progress').value = job.done;
      await new Promise((r) => setTimeout(r, 200));
    }
    if (job.status === 'error') throw new Error(job.message);
    const r = job.result;
    const what = `${plural(r.moved)} (${size(r.movedSize)})`;
    const parts = [r.dryRun ? `Dry run: ${what} would be moved. Nothing was changed.` : `Moved ${what} to the Trash.`];
    if (r.error) parts.push(r.error);
    if (r.notAttempted) parts.push(`${plural(r.notAttempted)} not attempted.`);
    if (r.skipped.length) parts.push(`${plural(r.skipped.length)} left in place:`);
    showNotice(parts.join(' '), r.skipped);
  } catch (err) {
    showNotice(err.message);
  } finally {
    setMoving(false);
    $('confirm').close();
    scrollTo(0, 0);
    if (!data.dryRun && !polling) poll(); // the server rescans after a move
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
  $('actions').hidden = n === 0 || !view || view === 'removed' || view === 'settings';
  return sel;
}

addEventListener('popstate', (e) => {
  if (data && $('status').hidden) showView(e.state?.group);
});
$('back').addEventListener('click', () => history.back());
$('all').addEventListener('change', () => selectItems(shown, $('all').checked));
$('search').addEventListener('input', () => {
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
      if (history.state?.group !== 'map') history.replaceState(null, ''); // start the new folder on a main view
      if (!polling) poll();
    }
  } catch (err) {
    toast(err.message);
  } finally {
    $('choose').disabled = false;
  }
});
$('move').addEventListener('click', () => {
  const sel = refresh();
  $('confirm-title').textContent = `Move ${plural(sel.moving.length)} (${size(sel.size)}) to the Trash?`;
  $('confirm-note').textContent = data.dryRun
    ? 'This is a dry run. Sweep will check each item, but nothing will be moved.'
    : 'You can put them back from the Trash. The space is freed only when you empty it.';
  $('confirm-move').textContent = data.dryRun ? 'Check items' : 'Move to Trash';
  const unsuggested = sel.moving.filter((i) => !i.verdict);
  $('confirm-unsuggested').hidden = !unsuggested.length;
  $('confirm-unsuggested').textContent = `This includes ${plural(unsuggested.length)} (${size(unsuggested.reduce((s, i) => s + i.size, 0))}) that Sweep didn’t suggest removing.`;
  $('confirm-warning').hidden = !sel.lastCopies.length;
  $('confirm-warning').querySelector('ul').replaceChildren(...sel.lastCopies.map((i) => el('li', { textContent: i.relPath })));
  $('confirm').showModal();
});
$('cancel').addEventListener('click', () => $('confirm').close());
$('confirm').addEventListener('cancel', (e) => moving && e.preventDefault()); // Esc
$('confirm-move').addEventListener('click', moveSelected);
$('notice-close').addEventListener('click', () => ($('notice').hidden = true));
for (const page of ['overview', 'map', 'removed', 'settings']) {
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
let mapWidth = 0;
new ResizeObserver(([entry]) => {
  const width = Math.round(entry.contentRect.width);
  if (view !== 'map' || width === mapWidth) return;
  mapWidth = width;
  drawMap();
  refresh();
}).observe($('map'));
$('open-trash').addEventListener('click', () => api('POST', 'open-trash').catch((e) => toast(e.message)));

poll();
stayConnected();
