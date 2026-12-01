// Renders a generated post as a PNG card in the page's colours: handle, post, and where
// to make your own. Drawn on a canvas at 2x so it stays sharp when pasted.
const CARD = { width: 600, pad: 16, border: 2, scale: 2, font: '"Maple Mono", monospace' };

function cardColours() {
  const css = getComputedStyle(document.documentElement);
  return {
    fg: css.getPropertyValue('--text-color').trim() || '#000',
    bg: css.getPropertyValue('--background-color').trim() || '#fff',
  };
}

// Word-wrap to maxWidth; words longer than a line are split by character.
function wrapLines(ctx, text, maxWidth) {
  const lines = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).flatMap(w => splitLong(ctx, w, maxWidth))) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > maxWidth) { lines.push(line); line = word; }
      else line = next;
    }
    lines.push(line);
  }
  return lines;
}

function splitLong(ctx, word, maxWidth) {
  if (ctx.measureText(word).width <= maxWidth) return [word];
  const parts = [];
  let part = '';
  for (const ch of word) {
    if (ctx.measureText(part + ch).width > maxWidth) { parts.push(part); part = ''; }
    part += ch;
  }
  return [...parts, part];
}

function cardLayout(ctx, text) {
  const { width, pad } = CARD;
  ctx.font = `400 20px ${CARD.font}`;
  const lines = wrapLines(ctx, text, width - pad * 4);
  const head = 56, body = lines.length * 28 + pad * 2, foot = 40;
  return { lines, head, body, foot, height: pad * 2 + head + body + foot };
}

// Square-cropped avatar (if any) then the handle, vertically centred on midY.
function drawHeader(ctx, handle, avatar, left, midY) {
  const size = 36;
  if (avatar) {
    const side = Math.min(avatar.width, avatar.height);
    const sx = (avatar.width - side) / 2, sy = (avatar.height - side) / 2;
    ctx.drawImage(avatar, sx, sy, side, side, left, midY - size / 2, size, size);
    left += size + 12;
  }
  ctx.font = `700 18px ${CARD.font}`;
  ctx.fillText(`@${handle}`, left, midY);
}

function drawCard(text, handle, link, avatar) {
  const ctx = document.createElement('canvas').getContext('2d');
  const { lines, head, body, foot, height } = cardLayout(ctx, text);
  const { width, pad, border, scale } = CARD;
  const { fg, bg } = cardColours();
  Object.assign(ctx.canvas, { width: width * scale, height: height * scale });
  ctx.scale(scale, scale);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // box with header / body / footer rules, like the site's header table
  const x = pad, y = pad, w = width - pad * 2, h = height - pad * 2;
  ctx.strokeStyle = fg;
  ctx.lineWidth = border;
  ctx.strokeRect(x, y, w, h);
  ctx.beginPath();
  ctx.moveTo(x, y + head); ctx.lineTo(x + w, y + head);
  ctx.moveTo(x, y + head + body); ctx.lineTo(x + w, y + head + body);
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.textBaseline = 'middle';
  drawHeader(ctx, handle, avatar, x + pad, y + head / 2);
  ctx.font = `400 20px ${CARD.font}`;
  lines.forEach((line, i) => ctx.fillText(line, x + pad, y + head + pad + 14 + i * 28));
  ctx.globalAlpha = 0.65;
  ctx.font = `200 14px ${CARD.font}`;
  ctx.fillText(`make your own: ${link}`, x + pad, y + head + body + foot / 2);
  ctx.globalAlpha = 1;
  return ctx.canvas;
}

async function cardBlob(text, handle, avatarPromise) {
  await Promise.all(['400 20px', '700 18px', '200 14px'].map(f => document.fonts.load(`${f} ${CARD.font}`)));
  const link = location.host ? location.host + location.pathname.replace(/index\.html$/, '') : 'bajortski.net';
  const canvas = drawCard(text, handle, link, await avatarPromise);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

function downloadBlob(blob, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Copies the card to the clipboard; where image copy isn't supported, downloads it instead.
// Returns 'copied' or 'saved'.
async function copyCard(text, handle, avatar) {
  const blob = cardBlob(text, handle, avatar);
  try {
    // Safari wants the ClipboardItem built synchronously inside the click, holding a promise.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return 'copied';
  } catch (err) {
    downloadBlob(await blob, `markov-${handle}.png`);
    return 'saved';
  }
}
