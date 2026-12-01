// Offline Discord data package parser (ZIP + folder + CSV/JSON). No network calls, no DOM.
const DISCORD_URL_RE = /https?:\/\/\S+/g;
const CUSTOM_EMOJI_RE = /<a?:([a-zA-Z0-9_]+):\d+>/g;
const MENTION_RE = /<@[!&]?\d+>|<#\d+>/g;
const DM_TYPES = new Set([1, 3, '1', '3', 'DM', 'GROUP_DM']);

const textDecoder = new TextDecoder('utf-8');

function normalizePath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function splitDir(path) {
  const i = path.lastIndexOf('/');
  return i === -1 ? { dir: '', name: path } : { dir: path.slice(0, i), name: path.slice(i + 1) };
}

function classifyPath(rawPath) {
  const path = normalizePath(rawPath);
  const low = path.toLowerCase();
  if (!low || low.endsWith('/')) return null;
  if (low === 'user.json' || low.endsWith('/account/user.json') || low === 'account/user.json') {
    return { kind: 'user', path };
  }
  if (/^(?:.*\/)?account\/avatar\.(png|jpe?g|webp|gif)$/.test(low)) {
    return { kind: 'avatar', path };
  }
  if (low === 'index.json' || low.endsWith('/messages/index.json') || low === 'messages/index.json') {
    return { kind: 'index', path };
  }
  const { dir, name } = splitDir(low);
  if (name === 'channel.json') return { kind: 'channel', dir: splitDir(path).dir, path };
  if (name === 'messages.json') return { kind: 'messages', fmt: 'json', dir: splitDir(path).dir, path };
  if (name === 'messages.csv') return { kind: 'messages', fmt: 'csv', dir: splitDir(path).dir, path };
  return null;
}

// ---------- minimal streaming ZIP reader (STORE + DEFLATE + ZIP64) ----------
function findEocd(view) {
  for (let i = view.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) !== 0x06054b50) continue;
    if (i + 22 + view.getUint16(i + 20, true) === view.byteLength) return i;
  }
  throw new Error('not a valid zip archive');
}

async function readZip64Info(file, tailView, tailStart, eocdPos) {
  const locPos = eocdPos - 20;
  if (locPos < 0 || tailView.getUint32(locPos, true) !== 0x07064b50) return null;
  const eocd64Offset = Number(tailView.getBigUint64(locPos + 8, true));
  const buf = await file.slice(eocd64Offset, eocd64Offset + 56).arrayBuffer();
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== 0x06064b50) return null;
  return {
    entryCount: Number(v.getBigUint64(32, true)),
    cdSize: Number(v.getBigUint64(40, true)),
    cdOffset: Number(v.getBigUint64(48, true)),
  };
}

function readZip64Extra(view, start, len, comp, uncomp, offset) {
  let pos = start;
  const end = start + len;
  while (pos + 4 <= end) {
    const id = view.getUint16(pos, true);
    const sz = view.getUint16(pos + 2, true);
    if (id === 0x0001) {
      let p = pos + 4;
      if (uncomp === 0xffffffff && p + 8 <= pos + 4 + sz) { uncomp = Number(view.getBigUint64(p, true)); p += 8; }
      if (comp === 0xffffffff && p + 8 <= pos + 4 + sz) { comp = Number(view.getBigUint64(p, true)); p += 8; }
      if (offset === 0xffffffff && p + 8 <= pos + 4 + sz) { offset = Number(view.getBigUint64(p, true)); }
      return { comp, uncomp, offset };
    }
    pos += 4 + sz;
  }
  return { comp, uncomp, offset };
}

function parseCdRecord(view, bytes, pos) {
  if (view.getUint32(pos, true) !== 0x02014b50) throw new Error('corrupt zip central directory');
  const method = view.getUint16(pos + 10, true);
  let comp = view.getUint32(pos + 20, true);
  let uncomp = view.getUint32(pos + 24, true);
  const nameLen = view.getUint16(pos + 28, true);
  const extraLen = view.getUint16(pos + 30, true);
  const commentLen = view.getUint16(pos + 32, true);
  let offset = view.getUint32(pos + 42, true);
  const name = textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
  if (comp === 0xffffffff || uncomp === 0xffffffff || offset === 0xffffffff) {
    ({ comp, uncomp, offset } = readZip64Extra(view, pos + 46 + nameLen, extraLen, comp, uncomp, offset));
  }
  return { entry: { name, method, comp, uncomp, offset }, nextPos: pos + 46 + nameLen + extraLen + commentLen };
}

async function listZipEntries(file, wantedFn) {
  const tailLen = Math.min(file.size, 65557);
  const tailStart = file.size - tailLen;
  const tailView = new DataView(await file.slice(tailStart, file.size).arrayBuffer());
  const eocdPos = findEocd(tailView);
  let entryCount = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const z64 = await readZip64Info(file, tailView, tailStart, eocdPos);
    if (z64) ({ entryCount, cdSize, cdOffset } = z64);
  }
  const cdBuf = await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdView = new DataView(cdBuf);
  const cdBytes = new Uint8Array(cdBuf);
  const matched = [];
  for (let i = 0, pos = 0; i < entryCount && pos < cdBytes.byteLength; i++) {
    const { entry, nextPos } = parseCdRecord(cdView, cdBytes, pos);
    pos = nextPos;
    const cls = wantedFn(entry.name);
    if (cls) matched.push({ entry, cls });
  }
  return matched;
}

async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('zip decompression not supported in this browser; unzip the folder and load it instead');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

async function readZipEntryBytes(file, entry) {
  const hdr = new DataView(await file.slice(entry.offset, entry.offset + 30).arrayBuffer());
  if (hdr.getUint32(0, true) !== 0x04034b50) throw new Error(`bad zip header for ${entry.name}`);
  const dataStart = entry.offset + 30 + hdr.getUint16(26, true) + hdr.getUint16(28, true);
  const payload = new Uint8Array(await file.slice(dataStart, dataStart + entry.comp).arrayBuffer());
  if (entry.method === 0) return payload;
  if (entry.method === 8) return inflateRawBytes(payload);
  throw new Error(`unsupported zip method ${entry.method} for ${entry.name}`);
}

// ---------- CSV + JSON message parsing ----------
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell); cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function parseMessagesCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const headers = rows[0].map(h => h.trim().toLowerCase());
  const col = headers.findIndex(h => h === 'contents' || h === 'content');
  if (col === -1) return [];
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const val = rows[i][col];
    if (val) out.push(val);
  }
  return out;
}

function parseMessagesJson(text) {
  if (!text.trim()) return [];
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : (Array.isArray(data.messages) ? data.messages : []);
  const out = [];
  for (const m of list) {
    const val = m && (m.contents ?? m.Contents ?? m.content);
    if (typeof val === 'string' && val) out.push(val);
  }
  return out;
}

function cleanDiscordText(raw) {
  return raw
    .replace(DISCORD_URL_RE, '')
    .replace(CUSTOM_EMOJI_RE, ':$1:')
    .replace(MENTION_RE, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function cleanDiscordTexts(rawTexts) {
  const out = [];
  for (const raw of rawTexts) {
    const cleaned = cleanDiscordText(raw);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

// ---------- package assembly ----------
function formatHandle(user) {
  if (!user) return 'discord';
  const name = user.username || user.global_name;
  if (!name) return 'discord';
  const disc = user.discriminator;
  if (disc && disc !== '0' && !name.includes('#')) return `${name}#${disc}`;
  return name;
}

function lookupIndexLabel(indexMap, id, dir) {
  if (!indexMap) return '';
  const dirBase = splitDir(dir).name;
  const bare = (id || dirBase).replace(/^c/i, '');
  return indexMap[id] || indexMap[bare] || indexMap[`c${bare}`] || indexMap[dirBase] || '';
}

function channelMetadata(dir, meta, indexMap) {
  const id = (meta && meta.id) || splitDir(dir).name.replace(/^c/i, '') || dir;
  const indexLabel = lookupIndexLabel(indexMap, id, dir);
  const kind = meta ? (DM_TYPES.has(meta.type) ? 'dm' : 'server')
    : (/^direct message/i.test(indexLabel) ? 'dm' : 'server');
  const guildName = (meta && meta.guild && meta.guild.name) || '';
  let label = indexLabel || (meta && meta.name) || `channel ${id}`;
  if (guildName && meta && meta.name) label = `#${meta.name} (${guildName})`;
  else if (indexLabel && /^Direct Message with /i.test(indexLabel)) {
    label = `dm: ${indexLabel.replace(/^Direct Message with /i, '')}`;
  }
  return { id, kind, guildName, label };
}

async function isZipFile(file) {
  if (!file) return false;
  if (file.name.toLowerCase().endsWith('.zip')) return true;
  if (file.size < 4) return false;
  const sig = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return sig[0] === 0x50 && sig[1] === 0x4b && sig[2] === 0x03 && sig[3] === 0x04;
}

async function entriesFromZip(file) {
  const matched = await listZipEntries(file, classifyPath);
  return matched.map(({ entry, cls }) => ({
    cls,
    readText: async () => textDecoder.decode(await readZipEntryBytes(file, entry)),
    readBlob: async () => new Blob([await readZipEntryBytes(file, entry)]),
  }));
}

function entriesFromFileList(items) {
  const out = [];
  for (const item of items) {
    const file = item.file || item;
    const rawPath = item.path || file.webkitRelativePath || file.name;
    const cls = classifyPath(rawPath);
    if (!cls) continue;
    out.push({
      cls,
      readText: () => file.text(),
      readBlob: async () => file,
    });
  }
  return out;
}

function groupPackageEntries(entries) {
  let userEntry = null, avatarEntry = null, indexEntry = null;
  const dirs = new Map();
  for (const item of entries) {
    const { cls } = item;
    if (cls.kind === 'user') userEntry = userEntry || item;
    else if (cls.kind === 'avatar') avatarEntry = avatarEntry || item;
    else if (cls.kind === 'index') indexEntry = indexEntry || item;
    else {
      if (!dirs.has(cls.dir)) dirs.set(cls.dir, {});
      const slot = dirs.get(cls.dir);
      if (cls.kind === 'channel') slot.channel = item;
      else if (cls.fmt === 'json' || !slot.messages) { slot.messages = item; slot.fmt = cls.fmt; }
    }
  }
  return { userEntry, avatarEntry, indexEntry, dirs };
}

async function safeJson(entry) {
  if (!entry) return null;
  try { return JSON.parse(await entry.readText()); } catch (e) { return null; }
}

async function loadAvatarBitmap(avatarEntry) {
  if (!avatarEntry || typeof createImageBitmap !== 'function') return null;
  try { return await createImageBitmap(await avatarEntry.readBlob()); } catch (e) { return null; }
}

async function loadDiscordPackage(source, onProgress = () => {}) {
  const entries = Array.isArray(source) || (typeof FileList !== 'undefined' && source instanceof FileList)
    ? entriesFromFileList(source)
    : (await isZipFile(source) ? await entriesFromZip(source) : entriesFromFileList([source]));

  const { userEntry, avatarEntry, indexEntry, dirs } = groupPackageEntries(entries);
  const msgDirs = [...dirs.entries()].filter(([, slot]) => slot.messages);
  if (!msgDirs.length) {
    throw new Error('no discord messages found (expected messages.json or messages.csv)');
  }

  const [user, indexMap, avatar] = await Promise.all([
    safeJson(userEntry),
    safeJson(indexEntry),
    loadAvatarBitmap(avatarEntry),
  ]);

  const channels = [];
  let totalMessages = 0;
  for (let i = 0; i < msgDirs.length; i++) {
    const [dir, slot] = msgDirs[i];
    const [meta, rawText] = await Promise.all([safeJson(slot.channel), slot.messages.readText()]);
    const rawMsgs = slot.fmt === 'json' ? parseMessagesJson(rawText) : parseMessagesCsv(rawText);
    const texts = cleanDiscordTexts(rawMsgs);
    if (texts.length) {
      channels.push({ ...channelMetadata(dir, meta, indexMap), texts });
      totalMessages += texts.length;
    }
    if ((i + 1) % 25 === 0 || i + 1 === msgDirs.length) {
      onProgress({ done: i + 1, total: msgDirs.length, messages: totalMessages });
      await new Promise(r => setTimeout(r, 0));
    }
  }

  if (!totalMessages) throw new Error('package had no non-empty text messages');
  channels.sort((a, b) => b.texts.length - a.texts.length);
  return { handle: formatHandle(user), avatar, channels, totalMessages };
}

if (typeof module !== 'undefined') {
  module.exports = {
    classifyPath, parseCsv, parseMessagesCsv, parseMessagesJson,
    cleanDiscordText, cleanDiscordTexts, formatHandle, channelMetadata,
    listZipEntries, readZipEntryBytes, loadDiscordPackage,
  };
}
