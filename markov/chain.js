// Word-level Markov chain shared between bsky and discord markov pages.
const START = '\x02', END = '\x03';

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
    const choices = chain.get(state.join(' '));
    if (!choices || !choices.length) return out.join(' ');
    const next = pick(choices);
    if (next === END || [...out, next].join(' ').length > limit) return out.join(' ');
    out.push(next);
    state = [...state.slice(1), next];
  }
}

// A post that isn't one of the originals (or a chunk of one) copied out.
function generate(chain, k, corpus, tries = 200, limit = 300) {
  const seen = typeof corpus === 'function' ? corpus : t => corpus.includes(t);
  for (let i = 0; i < tries; i++) {
    const text = walk(chain, k, limit);
    if (text.split(' ').length >= 4 && !seen(text)) return text;
  }
  return walk(chain, k, limit);
}

if (typeof module !== 'undefined') module.exports = { START, END, buildChain, walk, generate };
