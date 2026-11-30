// Bluesky fetch + word-level Markov chain. No DOM in here; app.js wires it up.
const APPVIEW = 'https://public.api.bsky.app';
const START = '\x02', END = '\x03';
const URL_RE = /https?:\/\/\S+|\b[\w-]+(\.[\w-]+)+\/\S*…/g;

async function getJSON(url, params) {
  const u = params ? `${url}?${new URLSearchParams(params)}` : url;
  const r = await fetch(u);
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body.message || `${r.status} from ${new URL(u).host}`);
  }
  return r.json();
}

async function resolveDid(actor) {
  actor = actor.trim().replace(/^@/, '');
  if (actor.startsWith('did:')) return actor;
  const res = await getJSON(`${APPVIEW}/xrpc/com.atproto.identity.resolveHandle`, { handle: actor });
  return res.did;
}

async function resolvePds(did) {
  const doc = did.startsWith('did:web:')
    ? await getJSON(`https://${did.slice(8)}/.well-known/did.json`)
    : await getJSON(`https://plc.directory/${did}`);
  const svc = (doc.service || []).find(s => s.id.endsWith('atproto_pds'));
  if (!svc) throw new Error('no pds in did document');
  return svc.serviceEndpoint;
}

// Every post record, as {t: text, r: isReply}. onPage(count) reports progress.
async function fetchPosts(did, onPage) {
  const pds = await resolvePds(did);
  const posts = [];
  let cursor;
  do {
    const q = { repo: did, collection: 'app.bsky.feed.post', limit: 100 };
    if (cursor) q.cursor = cursor;
    const page = await getJSON(`${pds}/xrpc/com.atproto.repo.listRecords`, q);
    for (const rec of page.records) posts.push({ t: rec.value.text || '', r: !!rec.value.reply });
    cursor = page.records.length ? page.cursor : null;
    onPage(posts.length);
  } while (cursor);
  return posts;
}

// Profile picture as an ImageBitmap, or null. Read from the PDS rather than cdn.bsky.app,
// because the CDN sends no CORS headers and would taint the canvas.
async function fetchAvatar(did) {
  const pds = await resolvePds(did);
  const rec = await getJSON(`${pds}/xrpc/com.atproto.repo.getRecord`,
    { repo: did, collection: 'app.bsky.actor.profile', rkey: 'self' });
  const avatar = rec.value.avatar || {};
  const cid = (avatar.ref && avatar.ref.$link) || avatar.cid;
  if (!cid) return null;
  const r = await fetch(`${pds}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid })}`);
  return r.ok ? createImageBitmap(await r.blob()) : null;
}

function cleanTexts(posts, withReplies) {
  return posts
    .filter(p => withReplies || !p.r)
    .map(p => p.t.replace(URL_RE, '').trim())
    .filter(Boolean);
}

function buildChain(texts, k) {
  const chain = new Map();
  for (const text of texts) {
    const words = [...Array(k).fill(START), ...text.split(/\s+/), END];
    for (let i = 0; i + k < words.length; i++) {
      const key = words.slice(i, i + k).join(' ');
      if (!chain.has(key)) chain.set(key, []);
      chain.get(key).push(words[i + k]);
    }
  }
  return chain;
}

const pick = arr => arr[Math.floor(Math.random() * arr.length)];

function walk(chain, k, limit = 300) {
  let state = Array(k).fill(START);
  const out = [];
  for (;;) {
    const next = pick(chain.get(state.join(' ')));
    if (next === END || [...out, next].join(' ').length > limit) return out.join(' ');
    out.push(next);
    state = [...state.slice(1), next];
  }
}

// A post that isn't one of the originals (or a chunk of one) copied out.
function generate(chain, k, corpus, tries = 200) {
  for (let i = 0; i < tries; i++) {
    const text = walk(chain, k);
    if (text.split(' ').length >= 4 && !corpus.includes(text)) return text;
  }
  return walk(chain, k);
}
