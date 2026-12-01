// Bluesky fetch + text cleanup. Markov chain lives in chain.js; app.js wires it up.
const APPVIEW = 'https://public.api.bsky.app';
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
