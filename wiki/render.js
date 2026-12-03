function escapeText(text) {
  return String(text).replace(/[&<>]/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;'
  }[ch]));
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function slugify(text) {
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/\.(wiki|wikitext|md)$/i, '')
    .replace(/[_\s]+/g, '-')
    .replace(/[^a-z0-9\-/]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function safeHref(url) {
  const trimmed = String(url).trim();
  if (/^(https?:|mailto:|\/|\.\.?\/|#)/i.test(trimmed)) return trimmed;
  return '#';
}

function parsePageMeta(raw) {
  const meta = { title: '', updated: '', tags: [], noToc: false, forceToc: false };
  let body = String(raw).replace(/\r\n/g, '\n');

  body = body.replace(/\{\{\s*DISPLAYTITLE\s*:([^}]+)\}\}/gi, (_, t) => {
    meta.title = t.trim();
    return '';
  });
  body = body.replace(/<!--\s*updated\s*:\s*(.+?)\s*-->/gi, (_, d) => {
    meta.updated = d.trim();
    return '';
  });
  body = body.replace(/\[\[\s*Category\s*:([^\]|]+)(?:\|[^\]]*)?\]\]/gi, (_, cat) => {
    const clean = cat.trim();
    if (clean && !meta.tags.includes(clean)) meta.tags.push(clean);
    return '';
  });
  body = body.replace(/__(NOTOC|FORCETOC)__/g, (_, flag) => {
    if (flag === 'NOTOC') meta.noToc = true;
    else meta.forceToc = true;
    return '';
  });
  body = body.replace(/<!--[\s\S]*?-->/g, '');
  return { meta, body: body.trim() };
}

function makeStash() {
  const tokens = [];
  return {
    add(html) {
      tokens.push(html);
      return `\u0000${tokens.length - 1}\u0000`;
    },
    restore(text) {
      let out = text;
      for (let pass = 0; pass < 4 && out.includes('\u0000'); pass++) {
        out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[Number(i)] ?? '');
      }
      return out;
    }
  };
}

function parseTemplateArgs(parts) {
  const named = {};
  const pos = [];
  for (const raw of parts) {
    const eq = raw.indexOf('=');
    if (eq !== -1 && !/^\s*https?:/i.test(raw.slice(0, eq))) {
      named[raw.slice(0, eq).trim().toLowerCase()] = raw.slice(eq + 1).trim();
    } else {
      pos.push(raw.trim());
    }
  }
  return { named, pos };
}

function formatCite(named, pos, ctx) {
  const title = named.title || pos[0] || named.url || 'source';
  const url = named.url || '';
  const author = named.author || [named.first, named.last].filter(Boolean).join(' ');
  const rest = [named.work || named.website || named.publisher, named.date || named.year].filter(Boolean).join(', ');
  const linked = url
    ? `<a href="${escapeHtml(safeHref(url))}" rel="noopener">${escapeHtml(title)}</a>`
    : escapeHtml(title);
  const pieces = [author ? escapeHtml(author) : '', linked, rest ? escapeHtml(rest) : ''].filter(Boolean);
  return ctx.stash.add(pieces.join('. '));
}

function formatInfobox(name, parts, ctx) {
  const title = parts.find(p => /^\s*name\s*=|^\s*title\s*=/i.test(p))?.split('=').slice(1).join('=').trim()
    || name.replace(/^infobox\s*/i, '') || 'info';
  const rows = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!val || /^(name|title)$/i.test(key)) continue;
    rows.push(`<tr><th>${escapeHtml(key.toLowerCase())}</th><td>${renderInline(val, ctx)}</td></tr>`);
  }
  if (!rows.length) return '';
  return ctx.stash.add(`<div class="scroll-x"><table class="wiki-infobox"><thead><tr><th colspan="2">${escapeHtml(title.toLowerCase())}</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
}

const TEMPLATE_HANDLERS = {
  code: (_, pos, ctx) => ctx.stash.add(`<code>${escapeHtml(pos[0] || '')}</code>`),
  nowrap: (_, pos, ctx) => ctx.stash.add(`<span style="white-space: nowrap">${renderInline(pos[0] || '', ctx)}</span>`),
  main: (_, pos, ctx) => {
    const links = pos.filter(Boolean).map(p => renderWikiLink(p, '', '', ctx)).join(', ');
    return ctx.stash.add(`<p class="muted"><em>main page: ${links}</em></p>`);
  },
  'see also': (_, pos, ctx) => {
    const links = pos.filter(Boolean).map(p => renderWikiLink(p, '', '', ctx)).join(', ');
    return ctx.stash.add(`<p class="muted"><em>see also: ${links}</em></p>`);
  },
  'cite web': formatCite,
  'cite book': formatCite,
  'cite news': formatCite,
  citation: formatCite
};

function renderTemplate(inner, ctx) {
  const parts = inner.split('|');
  const rawName = (parts.shift() || '').trim();
  const key = rawName.toLowerCase();
  if (key.startsWith('infobox')) return formatInfobox(rawName, parts, ctx);
  const handler = TEMPLATE_HANDLERS[key];
  if (handler) {
    const { named, pos } = parseTemplateArgs(parts);
    return handler(named, pos, ctx);
  }
  return '';
}

function preprocessStashes(text, ctx) {
  let out = text;
  out = out.replace(/<nowiki>([\s\S]*?)<\/nowiki>/gi, (_, inner) =>
    ctx.stash.add(escapeHtml(inner)));
  out = out.replace(/<(?:pre|syntaxhighlight|source)(?:\s[^>]*)?>([\s\S]*?)<\/(?:pre|syntaxhighlight|source)>/gi, (_, inner) =>
    ctx.stash.add(`<pre><code>${escapeHtml(inner.replace(/^\n|\n$/g, ''))}</code></pre>`));
  out = out.replace(/<code>([\s\S]*?)<\/code>/gi, (_, inner) =>
    ctx.stash.add(`<code>${escapeHtml(inner)}</code>`));

  for (let pass = 0; pass < 4 && /\{\{[^{}]*\}\}/.test(out); pass++) {
    out = out.replace(/\{\{([^{}]*)\}\}/g, (_, inner) => renderTemplate(inner, ctx));
  }
  return out;
}

function registerRef(name, body, ctx) {
  const key = name ? name.toLowerCase() : '';
  if (key && ctx.refByName.has(key) && !body) {
    return ctx.refByName.get(key);
  }
  const idx = ctx.refs.length + 1;
  const entry = { idx, body: body || (key ? ctx.refByName.get(key)?.body || '' : '') };
  ctx.refs.push(entry);
  if (key && !ctx.refByName.has(key)) ctx.refByName.set(key, entry);
  return entry;
}

function processRefs(text, ctx) {
  let out = text.replace(/<ref(?:\s+name\s*=\s*["']?([^"'>/\s]+)["']?)?\s*(?:\/>|>([\s\S]*?)<\/ref>)/gi, (_, name, body) => {
    const entry = registerRef(name || '', (body || '').trim(), ctx);
    return ctx.stash.add(`<sup><a id="cite_ref-${entry.idx}" href="#cite_note-${entry.idx}">[${entry.idx}]</a></sup>`);
  });
  out = out.replace(/<references\s*\/?>/gi, () => {
    ctx.sawReferencesTag = true;
    return '\u0002REFERENCES\u0002';
  });
  return out;
}

function renderFileLink(target, args, ctx) {
  const name = target.replace(/^(File|Image):/i, '').trim();
  const src = name.includes('/') ? name : `images/${name}`;
  const caption = args.filter(a => !/^(thumb|thumbnail|left|right|center|none|\d+px|\d+x\d+px|frameless|border|alt=.*)$/i.test(a.trim())).pop() || '';
  const alt = args.find(a => /^alt=/i.test(a.trim()))?.slice(4).trim() || caption || name;
  return `<figure><img src="${escapeHtml(safeHref(src))}" alt="${escapeHtml(alt)}" loading="lazy">${caption ? `<figcaption>${renderInline(caption, ctx)}</figcaption>` : ''}</figure>`;
}

function renderWikiLink(rawTarget, label, trail, ctx) {
  const parts = rawTarget.split('|');
  const target = parts[0].trim();
  if (/^(File|Image):/i.test(target)) {
    return renderFileLink(target, parts.slice(1), ctx);
  }
  const [pagePart, hashPart] = target.split('#');
  const slug = slugify(pagePart || ctx.currentSlug);
  const exists = Boolean(ctx.pages && ctx.pages.has(slug));
  if (ctx.links && slug) ctx.links.add(slug);
  const baseText = (label || pagePart || slug).trim() + (trail || '');
  const hash = hashPart ? `#${encodeURIComponent(slugify(hashPart))}` : '';
  const cls = exists ? '' : ' class="wiki-missing" title="page does not exist yet"';
  return `<a href="?p=${encodeURIComponent(slug)}${hash}" data-wiki-slug="${escapeHtml(slug)}"${cls}>${escapeHtml(baseText)}</a>`;
}

function renderInline(text, ctx) {
  const stashed = [];
  const hold = html => {
    stashed.push(html);
    return `\u0001${stashed.length - 1}\u0001`;
  };

  let out = String(text)
    .replace(/\[\[([^\]]+)\]\]([a-z]*)/gi, (_, inner, trail) => {
      const pipe = inner.indexOf('|');
      const target = pipe === -1 ? inner : inner.slice(0, pipe);
      const label = pipe === -1 ? '' : inner.slice(pipe + 1);
      return hold(renderWikiLink(target, label, trail, ctx));
    })
    .replace(/\[(https?:\/\/[^\s\]]+)(?:\s+([^\]]+))?\]/gi, (_, url, label) => {
      const textLabel = label || `[${++ctx.extLinks}]`;
      return hold(`<a href="${escapeHtml(safeHref(url))}" rel="noopener">${escapeHtml(textLabel)}</a>`);
    })
    .replace(/(^|[\s(])(https?:\/\/[^\s<>\]]+)/gi, (_, pre, url) =>
      `${pre}${hold(`<a href="${escapeHtml(safeHref(url))}" rel="noopener">${escapeHtml(url)}</a>`)}`);

  out = escapeText(out)
    .replace(/'''''([\s\S]+?)'''''/g, '<strong><em>$1</em></strong>')
    .replace(/'''([\s\S]+?)'''/g, '<strong>$1</strong>')
    .replace(/''([\s\S]+?)''/g, '<em>$1</em>')
    .replace(/&lt;(del|s|sub|sup)&gt;([\s\S]*?)&lt;\/\1&gt;/gi, (_, tag, inner) =>
      `<${tag.toLowerCase()}>${inner}</${tag.toLowerCase()}>`)
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>');

  out = out.replace(/\u0001(\d+)\u0001/g, (_, i) => stashed[Number(i)]);
  return ctx.stash.restore(out);
}

function splitWikiTableCells(line, sep) {
  const clean = line.replace(/^\s*[!|]\s*/, '');
  return clean.split(sep).map(raw => {
    const singlePipe = raw.match(/^([^[\]{}]+)\|([^|][\s\S]*)$/);
    const attrs = {};
    let content = raw.trim();
    if (singlePipe && /\b(colspan|rowspan)\s*=/.test(singlePipe[1])) {
      const cs = singlePipe[1].match(/colspan\s*=\s*["']?(\d+)/i);
      const rs = singlePipe[1].match(/rowspan\s*=\s*["']?(\d+)/i);
      if (cs) attrs.colspan = cs[1];
      if (rs) attrs.rowspan = rs[1];
      content = singlePipe[2].trim();
    } else if (singlePipe && /\b(style|class|align|width)\s*=/.test(singlePipe[1])) {
      content = singlePipe[2].trim();
    }
    const attrStr = Object.entries(attrs).map(([k, v]) => ` ${k}="${v}"`).join('');
    return { attrStr, content };
  });
}

function renderWikiTable(lines, start, ctx) {
  let i = start + 1;
  let caption = '';
  const rows = [];
  let current = [];
  const flushRow = () => { if (current.length) { rows.push(current); current = []; } };

  while (i < lines.length && !/^\s*\|\}/.test(lines[i])) {
    const line = lines[i++];
    if (/^\s*\|\+/.test(line)) { caption = line.replace(/^\s*\|\+\s*/, ''); continue; }
    if (/^\s*\|-/.test(line)) { flushRow(); continue; }
    if (/^\s*!/.test(line)) {
      for (const c of splitWikiTableCells(line, '!!')) current.push({ tag: 'th', ...c });
    } else if (/^\s*\|/.test(line)) {
      for (const c of splitWikiTableCells(line, '||')) current.push({ tag: 'td', ...c });
    }
  }
  flushRow();
  const capHtml = caption ? `<caption>${renderInline(caption, ctx)}</caption>` : '';
  const bodyHtml = rows.map(r =>
    `<tr>${r.map(c => `<${c.tag}${c.attrStr}>${renderInline(c.content, ctx)}</${c.tag}>`).join('')}</tr>`
  ).join('');
  return { next: i + 1, html: `<div class="scroll-x"><table class="wikitable">${capHtml}<tbody>${bodyHtml}</tbody></table></div>` };
}

const LIST_TAG = { '*': 'ul', '#': 'ol', ';': 'dl', ':': 'dl' };
const ITEM_TAG = { '*': 'li', '#': 'li', ';': 'dt', ':': 'dd' };

function renderWikiList(lines, start, ctx) {
  const stack = [];
  const out = [];
  let i = start;

  const closeTo = depth => {
    while (stack.length > depth) {
      const top = stack.pop();
      out.push(`</${top.item}></${top.list}>`);
    }
  };

  while (i < lines.length) {
    const m = lines[i].match(/^([*#;:]+)\s*(.*)$/);
    if (!m) break;
    const sigil = m[1];
    const text = m[2];
    let common = 0;
    while (common < stack.length && common < sigil.length && stack[common].ch === sigil[common]) {
      common++;
    }
    closeTo(common);
    for (let k = common; k < sigil.length; k++) {
      const ch = sigil[k];
      const list = LIST_TAG[ch];
      const item = ITEM_TAG[ch];
      out.push(`<${list}><${item}>`);
      stack.push({ ch, list, item });
    }
    if (common === sigil.length && stack.length) {
      const top = stack[stack.length - 1];
      const nextItem = ITEM_TAG[sigil[sigil.length - 1]];
      out.push(`</${top.item}><${nextItem}>`);
      top.item = nextItem;
    }
    if (sigil.endsWith(';') && text.includes(':')) {
      const idx = text.indexOf(':');
      out.push(`${renderInline(text.slice(0, idx).trim(), ctx)}</dt><dd>${renderInline(text.slice(idx + 1).trim(), ctx)}`);
      stack[stack.length - 1].item = 'dd';
    } else {
      out.push(renderInline(text, ctx));
    }
    i++;
  }
  closeTo(0);
  return { next: i, html: out.join('') };
}

function renderHeading(line, ctx) {
  const m = line.match(/^(=+)\s*(.*?)\s*\1\s*$/);
  const level = Math.min(6, m[1].length);
  const text = m[2].trim();
  const id = slugify(text);
  if (level >= 2 && level <= 4 && ctx.toc) {
    ctx.toc.push({ level, id, text });
  }
  return `<h${level} id="${escapeHtml(id)}">${renderInline(text, ctx)}</h${level}>`;
}

function renderLeadingPre(lines, start, ctx) {
  const buf = [];
  let i = start;
  while (i < lines.length && /^ /.test(lines[i])) {
    buf.push(ctx.stash.restore(lines[i++].slice(1)));
  }
  return { next: i, html: `<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>` };
}

function renderBlockquote(lines, start, ctx) {
  const buf = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i++];
    const cleaned = line.replace(/^<blockquote>/i, '');
    if (/<\/blockquote>/i.test(cleaned)) {
      buf.push(cleaned.replace(/<\/blockquote>/i, ''));
      break;
    }
    buf.push(cleaned);
  }
  return { next: i, html: `<blockquote><p>${renderInline(buf.join(' ').trim(), ctx)}</p></blockquote>` };
}

function isBlockStart(line) {
  return !line.trim()
    || /^(=+)\s*.*?\s*\1\s*$/.test(line)
    || /^----+\s*$/.test(line)
    || /^\s*\{\|/.test(line)
    || /^[*#;:]/.test(line)
    || /^ /.test(line)
    || /^<blockquote>/i.test(line)
    || line.trim() === '\u0002REFERENCES\u0002';
}

function renderParagraph(lines, start, ctx) {
  const buf = [];
  let i = start;
  while (i < lines.length && !isBlockStart(lines[i])) {
    buf.push(lines[i++].trim());
  }
  const rendered = renderInline(buf.join(' '), ctx);
  if (/^<(?:figure|div|table|pre|p\b)/i.test(rendered) && !rendered.includes('<p>')) {
    return { next: i, html: rendered };
  }
  return { next: i, html: `<p>${rendered}</p>` };
}

function renderRefsBlock(ctx) {
  if (!ctx.refs.length) return '';
  const items = ctx.refs.map(r =>
    `<li id="cite_note-${r.idx}"><a href="#cite_ref-${r.idx}">^</a> ${renderInline(r.body, ctx)}</li>`
  ).join('');
  return `<section class="wiki-refs"><h2>references</h2><ol>${items}</ol></section>`;
}

function renderWikitext(body, opts = {}) {
  const ctx = {
    pages: opts.pages || null,
    currentSlug: opts.currentSlug || '',
    links: opts.links || null,
    toc: opts.toc || null,
    stash: makeStash(),
    refs: [],
    refByName: new Map(),
    sawReferencesTag: false,
    extLinks: 0
  };

  let prepared = preprocessStashes(body, ctx);
  prepared = processRefs(prepared, ctx);

  const lines = prepared.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.trim() === '\u0002REFERENCES\u0002') {
      out.push(renderRefsBlock(ctx)); i++;
    } else if (/^(=+)\s*(.*?)\s*\1\s*$/.test(line)) {
      out.push(renderHeading(line, ctx)); i++;
    } else if (/^----+\s*$/.test(line)) {
      out.push('<hr>'); i++;
    } else if (/^\s*\{\|/.test(line)) {
      const res = renderWikiTable(lines, i, ctx);
      out.push(res.html); i = res.next;
    } else if (/^[*#;:]/.test(line)) {
      const res = renderWikiList(lines, i, ctx);
      out.push(res.html); i = res.next;
    } else if (/^ /.test(line)) {
      const res = renderLeadingPre(lines, i, ctx);
      out.push(res.html); i = res.next;
    } else if (/^<blockquote>/i.test(line)) {
      const res = renderBlockquote(lines, i, ctx);
      out.push(res.html); i = res.next;
    } else {
      const res = renderParagraph(lines, i, ctx);
      out.push(res.html); i = res.next;
    }
  }
  if (ctx.refs.length && !ctx.sawReferencesTag) {
    out.push(renderRefsBlock(ctx));
  }
  return out.join('\n');
}
