const $ = id => document.getElementById(id);
const SKIP_DIRS = new Set(['activity', 'servers', 'voice', 'ads', 'programs', 'support']);
const state = { pkg: null, chain: null, chainKey: null, corpus: null };

function setStatus(text) { $('status').firstChild.textContent = text + ' · '; }

function updateNetworkNote() {
  const online = navigator.onLine;
  const el = $('network-note');
  el.textContent = online
    ? 'network: online (disconnect anytime — this page makes zero requests)'
    : 'network: offline (running locally in memory)';
  el.classList.toggle('offline-ok', !online);
}

// ---------- directory drag-and-drop traversal ----------
function readDirBatch(reader) {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

async function readEntryTree(entry, prefix = '') {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    return [{ path: prefix + entry.name, file }];
  }
  if (!entry.isDirectory) return [];
  if (SKIP_DIRS.has(entry.name.toLowerCase())) return [];
  const reader = entry.createReader();
  const out = [];
  for (;;) {
    const batch = await readDirBatch(reader);
    if (!batch.length) break;
    for (const child of batch) {
      out.push(...await readEntryTree(child, `${prefix}${entry.name}/`));
    }
  }
  return out;
}

async function collectDroppedSource(dt) {
  const items = [...(dt.items || [])];
  const entries = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (entries.some(e => e.isDirectory)) {
    const files = [];
    for (const entry of entries) files.push(...await readEntryTree(entry));
    return files;
  }
  if (dt.files && dt.files.length > 1) return [...dt.files];
  return dt.files && dt.files[0];
}

// ---------- scope dropdown ----------
function addOptGroup(parent, label, items) {
  if (!items.length) return;
  const grp = document.createElement('optgroup');
  grp.label = label;
  for (const [value, text] of items) grp.append(new Option(text, value));
  parent.append(grp);
}

function populateScope(pkg) {
  const sel = $('scope');
  const dmCount = pkg.channels.filter(c => c.kind === 'dm').reduce((n, c) => n + c.texts.length, 0);
  const srvCount = pkg.channels.filter(c => c.kind === 'server').reduce((n, c) => n + c.texts.length, 0);
  const opts = [new Option(`all messages (${pkg.totalMessages.toLocaleString()})`, 'all')];
  if (dmCount) opts.push(new Option(`dms only (${dmCount.toLocaleString()})`, 'dms'));
  if (srvCount) opts.push(new Option(`servers only (${srvCount.toLocaleString()})`, 'servers'));
  sel.replaceChildren(...opts);

  const guilds = new Map();
  for (const c of pkg.channels) {
    if (c.guildName) guilds.set(c.guildName, (guilds.get(c.guildName) || 0) + c.texts.length);
  }
  const guildItems = [...guilds.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, n]) => [`guild:${name}`, `${name} (${n.toLocaleString()})`]);
  addOptGroup(sel, 'servers', guildItems);

  const chanItems = pkg.channels.slice(0, 120)
    .map((c, i) => [`chan:${i}`, `${c.label} (${c.texts.length.toLocaleString()})`]);
  addOptGroup(sel, 'channels / dms', chanItems);
  sel.disabled = false;
}

function scopedTexts(pkg, scope) {
  if (scope === 'all') return pkg.channels.flatMap(c => c.texts);
  if (scope === 'dms') return pkg.channels.filter(c => c.kind === 'dm').flatMap(c => c.texts);
  if (scope === 'servers') return pkg.channels.filter(c => c.kind === 'server').flatMap(c => c.texts);
  if (scope.startsWith('guild:')) {
    const g = scope.slice(6);
    return pkg.channels.filter(c => c.guildName === g).flatMap(c => c.texts);
  }
  if (scope.startsWith('chan:')) {
    const c = pkg.channels[+scope.slice(5)];
    return c ? c.texts : [];
  }
  return [];
}

// ---------- loading + generating ----------
async function handleSource(source) {
  if (!source) return;
  $('pick-zip').disabled = $('pick-dir').disabled = $('generate').disabled = true;
  try {
    setStatus('reading package');
    const pkg = await loadDiscordPackage(source, p => {
      setStatus(`parsed ${p.done}/${p.total} channels · ${p.messages.toLocaleString()} messages`);
    });
    Object.assign(state, { pkg, chain: null, chainKey: null, corpus: null });
    populateScope(pkg);
    $('generate').disabled = false;
    setStatus(`${pkg.totalMessages.toLocaleString()} messages across ${pkg.channels.length} channels (${pkg.handle})`);
    run();
  } catch (err) {
    setStatus(`error: ${err.message}`);
  } finally {
    $('pick-zip').disabled = $('pick-dir').disabled = false;
  }
}

function ensureChain() {
  const k = +$('order').value, scope = $('scope').value;
  const key = `${k}:${scope}`;
  if (state.chainKey === key) return k;
  const texts = scopedTexts(state.pkg, scope);
  if (!texts.length) throw new Error('no messages in selected scope');
  const exact = new Set(texts);
  const joined = texts.length <= 20000 ? texts.join('\n') : '';
  const corpus = t => exact.has(t) || (joined && joined.includes(t));
  Object.assign(state, { chain: buildChain(texts, k), corpus, chainKey: key });
  return k;
}

function postItem(text) {
  const li = document.createElement('li');
  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.textContent = text;
  const actions = document.createElement('div');
  actions.className = 'post-actions';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'copy image';
  const { handle, avatar } = state.pkg;
  copy.onclick = () => copyCard(text, handle, avatar).then(result => { copy.textContent = result; });
  actions.append(copy, Object.assign(document.createElement('span'), { textContent: `${text.length} chars` }));
  li.append(panel, actions);
  return li;
}

function run() {
  if (!state.pkg) return;
  try {
    const k = ensureChain();
    const n = Math.min(50, Math.max(1, +$('count').value || 10));
    const tries = state.pkg.totalMessages > 20000 ? 60 : 200;
    const out = Array.from({ length: n }, () => generate(state.chain, k, state.corpus, tries));
    $('posts').replaceChildren(...out.map(postItem));
  } catch (err) {
    setStatus(`error: ${err.message}`);
  }
}

// ---------- wiring ----------
$('pick-zip').addEventListener('click', () => $('zip-input').click());
$('pick-dir').addEventListener('click', () => $('dir-input').click());
$('zip-input').addEventListener('change', e => {
  const file = e.target.files[0];
  e.target.value = '';
  handleSource(file);
});
$('dir-input').addEventListener('change', e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) handleSource(files);
});

const dropzone = $('dropzone');
dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('dragover'); });
dropzone.addEventListener('dragleave', e => {
  if (!dropzone.contains(e.relatedTarget)) dropzone.classList.remove('dragover');
});
dropzone.addEventListener('drop', async e => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  handleSource(await collectDroppedSource(e.dataTransfer));
});

$('generate').addEventListener('click', run);
['order', 'scope'].forEach(id => $(id).addEventListener('change', run));

function setOrder(k) { $('order').value = k; run(); }

const KEYS = {
  g: run,
  o: () => $('zip-input').click(),
  f: () => $('dir-input').click(),
  1: () => setOrder(1),
  2: () => setOrder(2),
  3: () => setOrder(3),
};

document.addEventListener('keydown', e => {
  const el = e.target;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.isContentEditable)) return;
  const action = KEYS[e.key];
  if (!action) return;
  e.preventDefault();
  action();
});

updateNetworkNote();
window.addEventListener('online', updateNetworkNote);
window.addEventListener('offline', updateNetworkNote);
