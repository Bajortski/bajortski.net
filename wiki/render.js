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
    .replace(/\.md$/i, '')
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

function parseTagValue(val) {
  return val.replace(/^\[|\]$/g, '')
    .split(',')
    .map(t => t.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

function parseFrontmatter(raw) {
  const meta = { title: '', updated: '', summary: '', tags: [] };
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta, body: raw };
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === 'tags') meta.tags = parseTagValue(val);
    else if (key in meta) meta[key] = val.replace(/^["']|["']$/g, '');
  }
  return { meta, body: match[2] };
}

function renderWikiLink(rawTarget, label, ctx) {
  const [pagePart, hashPart] = rawTarget.split('#');
  const slug = slugify(pagePart || ctx.currentSlug);
  const exists = Boolean(ctx.pages && ctx.pages.has(slug));
  if (ctx.links && slug) ctx.links.add(slug);
  const display = escapeHtml((label || pagePart || slug).trim());
  const hash = hashPart ? `#${encodeURIComponent(slugify(hashPart))}` : '';
  const cls = exists ? '' : ' class="wiki-missing" title="page does not exist yet"';
  return `<a href="?p=${encodeURIComponent(slug)}${hash}" data-wiki-slug="${escapeHtml(slug)}"${cls}>${display}</a>`;
}

function renderInline(text, ctx) {
  const tokens = [];
  const stash = html => {
    tokens.push(html);
    return `\u0000${tokens.length - 1}\u0000`;
  };
  let out = String(text)
    .replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`))
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) =>
      stash(`<img src="${escapeHtml(safeHref(src))}" alt="${escapeHtml(alt)}" loading="lazy">`))
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) =>
      stash(renderWikiLink(target, label, ctx)))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) =>
      stash(`<a href="${escapeHtml(safeHref(href))}">${escapeHtml(label)}</a>`));

  out = escapeHtml(out)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');

  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
}

function splitTableRow(line) {
  return line.trim()
    .replace(/\\\|/g, '\u0001')
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(c => c.trim().replace(/\u0001/g, '|'));
}

function isTableRule(line) {
  return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line);
}

function renderTable(lines, start, ctx) {
  const headers = splitTableRow(lines[start]);
  let i = start + 2;
  const rows = [];
  while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
    rows.push(splitTableRow(lines[i++]));
  }
  const headHtml = headers.map(h => `<th>${renderInline(h, ctx)}</th>`).join('');
  const bodyHtml = rows.map(r =>
    `<tr>${headers.map((_, idx) => `<td>${renderInline(r[idx] || '', ctx)}</td>`).join('')}</tr>`
  ).join('');
  return {
    next: i,
    html: `<div class="scroll-x"><table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`
  };
}

function renderList(lines, start, ordered, ctx) {
  const tag = ordered ? 'ol' : 'ul';
  const re = ordered ? /^\s*\d+\.\s+(.*)$/ : /^\s*[-*]\s+(.*)$/;
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(re);
    if (!m) break;
    items.push(`<li>${renderInline(m[1], ctx)}</li>`);
    i++;
  }
  return { next: i, html: `<${tag}>${items.join('')}</${tag}>` };
}

function renderBlockquote(lines, start, ctx) {
  const parts = [];
  let i = start;
  while (i < lines.length && /^\s*>/.test(lines[i])) {
    parts.push(lines[i].replace(/^\s*>\s?/, ''));
    i++;
  }
  return { next: i, html: `<blockquote><p>${renderInline(parts.join(' '), ctx)}</p></blockquote>` };
}

function renderCodeBlock(lines, start) {
  const buf = [];
  let i = start + 1;
  while (i < lines.length && !/^\s*```/.test(lines[i])) {
    buf.push(lines[i++]);
  }
  return { next: i + 1, html: `<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>` };
}

function renderHeading(line, ctx) {
  const m = line.match(/^(#{1,6})\s+(.*)$/);
  const level = m[1].length;
  const id = slugify(m[2]);
  if (level >= 2 && level <= 4 && ctx.toc) {
    ctx.toc.push({ level, id, text: m[2].trim() });
  }
  return `<h${level} id="${escapeHtml(id)}">${renderInline(m[2], ctx)}</h${level}>`;
}

function isBlockStart(line, nextLine) {
  return !line.trim()
    || /^\s*(```|#{1,6}\s|[-*_]{3,}\s*$|>\s?|[-*]\s+|\d+\.\s+)/.test(line)
    || (line.includes('|') && nextLine && isTableRule(nextLine));
}

function renderParagraph(lines, start, ctx) {
  const buf = [];
  let i = start;
  while (i < lines.length && !isBlockStart(lines[i], lines[i + 1])) {
    buf.push(lines[i++].trim());
  }
  return { next: i, html: `<p>${renderInline(buf.join(' '), ctx)}</p>` };
}

function renderMarkdown(body, ctx) {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*```/.test(line)) {
      const res = renderCodeBlock(lines, i);
      out.push(res.html); i = res.next;
    } else if (/^#{1,6}\s+/.test(line)) {
      out.push(renderHeading(line, ctx)); i++;
    } else if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push('<hr>'); i++;
    } else if (line.includes('|') && lines[i + 1] && isTableRule(lines[i + 1])) {
      const res = renderTable(lines, i, ctx);
      out.push(res.html); i = res.next;
    } else if (/^\s*>/.test(line)) {
      const res = renderBlockquote(lines, i, ctx);
      out.push(res.html); i = res.next;
    } else if (/^\s*[-*]\s+/.test(line)) {
      const res = renderList(lines, i, false, ctx);
      out.push(res.html); i = res.next;
    } else if (/^\s*\d+\.\s+/.test(line)) {
      const res = renderList(lines, i, true, ctx);
      out.push(res.html); i = res.next;
    } else {
      const res = renderParagraph(lines, i, ctx);
      out.push(res.html); i = res.next;
    }
  }
  return out.join('\n');
}
