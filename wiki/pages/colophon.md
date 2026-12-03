---
title: colophon
updated: 2026-12-03
tags: [meta]
---

this wiki is static markdown rendered client-side on [bajortski.net](index.html), deployed straight through github and cloudflare pages.

## adding pages

1. create a `.md` file in `wiki/pages/` with optional yaml frontmatter (`title`, `updated`, `tags`).
2. run `node wiki/build-index.mjs` to refresh `wiki/index.json`.
3. commit and push.

## shortcuts

- `/` focus search
- `a` all pages
- `r` random page
- `m` [[main-page|main page]]
- `t` toggle light / dark theme
