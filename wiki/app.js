const $ = id => document.getElementById(id);

const state = {
  pages: new Map(),
  order: [],
  backlinks: new Map(),
  current: 'main-page'
};

function setStatus(text) {
  const status = $('status');
  if (status && status.firstChild) status.firstChild.textContent = text + ' · ';
}

function getTargetFromLocation() {
  const params = new URLSearchParams(location.search);
  const raw = params.get('p') || location.hash.slice(1) || 'main-page';
  return raw.trim() || 'main-page';
}

function setNavSelected(target) {
  const map = {
    'main-page': 'nav-main',
    '_all': 'nav-all',
    '_categories': 'nav-categories'
  };
  for (const id of ['nav-main', 'nav-all', 'nav-categories']) {
    const el = $(id);
    if (!el) continue;
    const active = map[target] === id || (target.startsWith('_categories:') && id === 'nav-categories');
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
}

async function loadWiki() {
  const res = await fetch('wiki/index.json');
  if (!res.ok) throw new Error(`failed to load wiki/index.json (${res.status})`);
  const entries = await res.json();

  const loaded = await Promise.all(entries.map(async entry => {
    const file = typeof entry === 'string' ? entry : entry.file;
    const slug = slugify(file);
    const mdRes = await fetch(`wiki/pages/${file}`);
    if (!mdRes.ok) throw new Error(`failed to load ${file}`);
    const raw = await mdRes.text();
    const { meta, body } = parsePageMeta(raw);
    const title = meta.title || slug.replace(/-/g, ' ');
    return { slug, file, title, meta, body, links: new Set() };
  }));

  state.pages.clear();
  state.backlinks.clear();
  state.order = [];

  for (const page of loaded) {
    state.pages.set(page.slug, page);
    state.order.push(page.slug);
    state.backlinks.set(page.slug, []);
  }

  for (const page of loaded) {
    renderWikitext(page.body, { pages: state.pages, currentSlug: page.slug, links: page.links });
    for (const target of page.links) {
      if (target !== page.slug && state.backlinks.has(target)) {
        state.backlinks.get(target).push(page.slug);
      }
    }
  }
}

function renderToc(toc, meta) {
  const host = $('wiki-toc');
  const show = !meta.noToc && (meta.forceToc ? toc.length >= 1 : toc.length >= 2);
  if (!show) { host.replaceChildren(); return; }
  const items = toc.map(h =>
    `<li data-level="${h.level}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text.toLowerCase())}</a></li>`
  ).join('');
  host.innerHTML = `<div class="panel"><strong>contents</strong><ul>${items}</ul></div>`;
}

function renderMeta(page) {
  const parts = [];
  if (page.meta.updated) parts.push(`updated ${escapeHtml(page.meta.updated)}`);
  if (page.meta.tags.length) {
    const links = page.meta.tags.map(t =>
      `<a href="?p=${encodeURIComponent('_categories:' + slugify(t))}" data-wiki-slug="_categories:${escapeHtml(slugify(t))}">category:${escapeHtml(t.toLowerCase())}</a>`
    ).join(' ');
    parts.push(`<span class="wiki-tags">${links}</span>`);
  }
  $('wiki-meta').innerHTML = parts.join(' · ');
}

function renderBacklinks(slug) {
  const host = $('wiki-backlinks');
  const refs = state.backlinks.get(slug) || [];
  if (!refs.length) { host.replaceChildren(); return; }
  const items = refs.map(s => {
    const p = state.pages.get(s);
    return `<li><a href="?p=${encodeURIComponent(s)}" data-wiki-slug="${escapeHtml(s)}">${escapeHtml(p.title)}</a></li>`;
  }).join('');
  host.innerHTML = `<div class="panel"><strong>backlinks</strong><ul>${items}</ul></div>`;
}

function renderPage(rawSlug) {
  const slug = slugify(rawSlug);
  const page = state.pages.get(slug);
  if (!page) {
    $('wiki-title').textContent = rawSlug.replace(/-/g, ' ');
    $('wiki-meta').textContent = 'page not found';
    $('wiki-toc').replaceChildren();
    $('wiki-body').innerHTML = `<p>no page at <code>wiki/pages/${escapeHtml(slug)}.wiki</code> yet. <a href="?p=main-page" data-wiki-slug="main-page">return to main page</a>.</p>`;
    $('wiki-backlinks').replaceChildren();
    document.title = 'missing · wiki';
    setStatus(`${state.order.length} pages · missing`);
    return;
  }

  const toc = [];
  const html = renderWikitext(page.body, {
    pages: state.pages,
    currentSlug: slug,
    toc
  });

  $('wiki-title').textContent = page.title;
  renderMeta(page);
  renderToc(toc, page.meta);
  $('wiki-body').innerHTML = html;
  renderBacklinks(slug);
  document.title = `${page.title} · wiki`;
  const refs = (state.backlinks.get(slug) || []).length;
  setStatus(`${state.order.length} pages · ${refs} backlink${refs === 1 ? '' : 's'}`);
}

function renderAllPages() {
  const sorted = [...state.pages.values()].sort((a, b) => a.title.localeCompare(b.title));
  const items = sorted.map(p => {
    const updated = p.meta.updated ? ` <span class="muted">(${escapeHtml(p.meta.updated)})</span>` : '';
    return `<li><a href="?p=${encodeURIComponent(p.slug)}" data-wiki-slug="${escapeHtml(p.slug)}">${escapeHtml(p.title)}</a>${updated}</li>`;
  }).join('');

  $('wiki-title').textContent = 'all pages';
  $('wiki-meta').textContent = `${sorted.length} pages in wiki/pages`;
  $('wiki-toc').replaceChildren();
  $('wiki-body').innerHTML = `<ul class="tree"><li><p style="margin: 0;"><strong>/wiki</strong></p><ul>${items}</ul></li></ul>`;
  $('wiki-backlinks').replaceChildren();
  document.title = 'all pages · wiki';
  setStatus(`${sorted.length} pages`);
}

function collectCategories() {
  const cats = new Map();
  for (const page of state.pages.values()) {
    for (const raw of page.meta.tags) {
      const key = slugify(raw);
      if (!cats.has(key)) cats.set(key, { name: raw, pages: [] });
      cats.get(key).pages.push(page);
    }
  }
  return cats;
}

function renderCategories(filterKey) {
  const cats = collectCategories();
  $('wiki-toc').replaceChildren();
  $('wiki-backlinks').replaceChildren();

  if (filterKey) {
    const entry = cats.get(filterKey);
    const list = entry ? entry.pages : [];
    const items = list.map(p =>
      `<li><a href="?p=${encodeURIComponent(p.slug)}" data-wiki-slug="${escapeHtml(p.slug)}">${escapeHtml(p.title)}</a></li>`
    ).join('');
    $('wiki-title').textContent = `category:${entry ? entry.name.toLowerCase() : filterKey}`;
    $('wiki-meta').textContent = `${list.length} page${list.length === 1 ? '' : 's'}`;
    $('wiki-body').innerHTML = list.length ? `<ul>${items}</ul>` : '<p>no pages in this category.</p>';
    document.title = `category:${filterKey} · wiki`;
    setStatus(`${list.length} in category`);
    return;
  }

  const sorted = [...cats.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const items = sorted.map(([key, info]) =>
    `<li><a href="?p=${encodeURIComponent('_categories:' + key)}" data-wiki-slug="_categories:${escapeHtml(key)}">category:${escapeHtml(info.name.toLowerCase())}</a> <span class="muted">(${info.pages.length})</span></li>`
  ).join('');
  $('wiki-title').textContent = 'categories';
  $('wiki-meta').textContent = `${sorted.length} categories`;
  $('wiki-body').innerHTML = sorted.length ? `<ul>${items}</ul>` : '<p>no categories yet.</p>';
  document.title = 'categories · wiki';
  setStatus(`${sorted.length} categories`);
}

function excerptFor(body, query) {
  const clean = body.replace(/\s+/g, ' ').trim();
  const idx = clean.toLowerCase().indexOf(query);
  if (idx === -1) return clean.slice(0, 120);
  const start = Math.max(0, idx - 40);
  const end = Math.min(clean.length, idx + query.length + 80);
  return (start > 0 ? '...' : '') + clean.slice(start, end) + (end < clean.length ? '...' : '');
}

function renderSearch(rawQuery) {
  const q = rawQuery.trim().toLowerCase();
  if (!q) { navigate('main-page'); return; }
  const hits = [...state.pages.values()].filter(p =>
    p.title.toLowerCase().includes(q)
    || p.body.toLowerCase().includes(q)
    || p.meta.tags.some(t => t.toLowerCase().includes(q))
  );

  const items = hits.map(p =>
    `<li><a href="?p=${encodeURIComponent(p.slug)}" data-wiki-slug="${escapeHtml(p.slug)}">${escapeHtml(p.title)}</a><br><span class="muted">${escapeHtml(excerptFor(p.body, q))}</span></li>`
  ).join('');

  $('wiki-title').textContent = `search: ${rawQuery.trim()}`;
  $('wiki-meta').textContent = `${hits.length} match${hits.length === 1 ? '' : 'es'}`;
  $('wiki-toc').replaceChildren();
  $('wiki-body').innerHTML = hits.length ? `<ul>${items}</ul>` : '<p>nothing matched.</p>';
  $('wiki-backlinks').replaceChildren();
  document.title = `search: ${rawQuery.trim()} · wiki`;
  setStatus(`${hits.length} matches`);
}

const ROUTES = {
  _all: () => renderAllPages(),
  _categories: () => renderCategories('')
};

function showTarget(target) {
  state.current = target;
  setNavSelected(target);
  if (ROUTES[target]) ROUTES[target]();
  else if (target.startsWith('_categories:')) renderCategories(target.slice(12));
  else if (target.startsWith('_search:')) renderSearch(target.slice(8));
  else renderPage(target);
}

function navigate(target, push = true) {
  if (push) {
    history.pushState(null, '', `?p=${encodeURIComponent(target)}`);
  }
  showTarget(target);
  window.scrollTo(0, 0);
}

function openRandom() {
  if (!state.order.length) return;
  const pool = state.order.filter(s => s !== state.current);
  const pick = (pool.length ? pool : state.order)[Math.floor(Math.random() * (pool.length || state.order.length))];
  navigate(pick);
}

const KEYS = {
  '/': e => { e.preventDefault(); $('wiki-search').focus(); $('wiki-search').select(); },
  a: () => navigate('_all'),
  r: () => openRandom(),
  m: () => navigate('main-page')
};

document.addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  const fn = KEYS[e.key];
  if (fn) fn(e);
});

document.addEventListener('click', e => {
  const link = e.target.closest('a[data-wiki-slug]');
  if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(link.dataset.wikiSlug);
});

document.addEventListener('DOMContentLoaded', () => {
  $('nav-main').addEventListener('click', e => { e.preventDefault(); navigate('main-page'); });
  $('nav-all').addEventListener('click', e => { e.preventDefault(); navigate('_all'); });
  $('nav-categories').addEventListener('click', e => { e.preventDefault(); navigate('_categories'); });
  $('nav-random').addEventListener('click', openRandom);
  $('wiki-search-form').addEventListener('submit', e => {
    e.preventDefault();
    navigate(`_search:${$('wiki-search').value}`);
  });
  window.addEventListener('popstate', () => showTarget(getTargetFromLocation()));

  loadWiki()
    .then(() => showTarget(getTargetFromLocation()))
    .catch(err => {
      $('wiki-title').textContent = 'error';
      $('wiki-body').textContent = err.message;
      setStatus(`error: ${err.message}`);
    });
});
