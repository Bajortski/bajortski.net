const $ = id => document.getElementById(id);
const state = { posts: null, did: null, handle: null, chain: null, chainKey: null, corpus: '' };

function setStatus(text) { $('status').firstChild.textContent = text + ' · '; }

// ---------- cache: one account at a time in localStorage ----------
const CACHE_PREFIX = 'bsky-markov:';

function cacheGet(did) {
  try { return JSON.parse(localStorage.getItem(CACHE_PREFIX + did)); } catch (e) { return null; }
}

function cachePut(did, posts) {
  try {
    Object.keys(localStorage).filter(k => k.startsWith(CACHE_PREFIX)).forEach(k => localStorage.removeItem(k));
    localStorage.setItem(CACHE_PREFIX + did, JSON.stringify({ at: Date.now(), posts }));
  } catch (e) { /* too big or storage blocked: just don't cache */ }
}

// ---------- loading ----------
async function load(actor, refresh) {
  if (!actor.trim()) return;
  $('load').disabled = $('generate').disabled = true;
  try {
    setStatus(`resolving ${actor}`);
    const did = await resolveDid(actor);
    const cached = !refresh && cacheGet(did);
    const posts = cached ? cached.posts : await fetchPosts(did, n => setStatus(`fetched ${n} posts`));
    if (!cached) cachePut(did, posts);
    Object.assign(state, { posts, did, handle: actor.trim().replace(/^@/, ''), chainKey: null });
    history.replaceState(null, '', `${location.pathname}?h=${encodeURIComponent(state.handle)}`);
    setStatus(`${posts.length} posts from ${state.handle}${cached ? ' (cached, r refetches)' : ''}`);
    $('generate').disabled = false;
    run();
  } catch (err) {
    setStatus(`error: ${err.message}`);
  } finally {
    $('load').disabled = false;
  }
}

// ---------- generating ----------
function ensureChain() {
  const k = +$('order').value, replies = $('replies').checked;
  const key = `${k}:${replies}`;
  if (state.chainKey === key) return k;
  const texts = cleanTexts(state.posts, replies);
  if (!texts.length) throw new Error('no text posts to learn from');
  Object.assign(state, { chain: buildChain(texts, k), corpus: texts.join('\n'), chainKey: key });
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
  copy.textContent = 'copy';
  copy.onclick = () => navigator.clipboard.writeText(text).then(() => { copy.textContent = 'copied'; });
  const compose = document.createElement('a');
  compose.href = `https://bsky.app/intent/compose?text=${encodeURIComponent(text)}`;
  compose.target = '_blank';
  compose.rel = 'noopener';
  compose.textContent = 'open in composer';
  actions.append(copy, compose, Object.assign(document.createElement('span'), { textContent: `${text.length}/300` }));
  li.append(panel, actions);
  return li;
}

function run() {
  if (!state.posts) return;
  try {
    const k = ensureChain();
    const n = Math.min(50, Math.max(1, +$('count').value || 10));
    const out = Array.from({ length: n }, () => generate(state.chain, k, state.corpus));
    $('posts').replaceChildren(...out.map(postItem));
  } catch (err) {
    setStatus(`error: ${err.message}`);
  }
}

// ---------- wiring ----------
$('load-form').addEventListener('submit', e => {
  e.preventDefault();
  load($('handle').value);
});
$('generate').addEventListener('click', run);
['order', 'replies'].forEach(id => $(id).addEventListener('change', run));

function setOrder(k) { $('order').value = k; run(); }

const KEYS = {
  g: run,
  r: () => state.handle && load(state.handle, true),
  '/': () => $('handle').focus(),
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

const initial = new URLSearchParams(location.search).get('h');
if (initial) { $('handle').value = initial; load(initial); }
