const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const setting = require('../setting');
let ffmpegPath = null;
try { ffmpegPath = require('ffmpeg-static'); } catch (e) {}
if (!ffmpegPath || !fs.existsSync(ffmpegPath)) ffmpegPath = 'ffmpeg';
const hasFfmpeg = () => {
  try { return spawnSync(ffmpegPath, ['-version'], { timeout: 5000 }).status === 0; } catch (e) { return false; }
};
const FPS = setting.fps;
const W = 576, H = 1024;
const FONT_FILE = path.join(__dirname, 'fonts', 'DejaVuSansMono-Bold.ttf');
const FONT_REG_FILE = path.join(__dirname, 'fonts', 'DejaVuSansMono.ttf');
const FALLBACK_DIR = path.join(__dirname, 'fonts', 'fallback');
let family = fs.existsSync(FONT_FILE) ? 'CodeFont' : 'DejaVu Sans Mono';
let familyReg = fs.existsSync(FONT_REG_FILE) ? 'CodeFontReg' : family;
let fallbackFiles = [];
try { fallbackFiles = fs.readdirSync(FALLBACK_DIR).filter((f) => /\.(ttf|otf|ttc)$/i.test(f)).sort(); } catch (e) {}
const fallbackFamilies = fallbackFiles.map((f, i) => `CodeFB${i}`);
let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  fontsReady = true;
  const reg = (file, name) => { try { GlobalFonts.registerFromPath(file, name); } catch (e) {} };
  if (family === 'CodeFont') reg(FONT_FILE, 'CodeFont');
  if (familyReg === 'CodeFontReg') reg(FONT_REG_FILE, 'CodeFontReg');
  fallbackFiles.forEach((f, i) => reg(path.join(FALLBACK_DIR, f), `CodeFB${i}`));
}
const stackOf = (primary) => [primary, ...fallbackFamilies].map((n) => `"${n}"`).join(', ') + ', monospace';
const C = {
  purple: '#ff6b3d', yellow: '#ffd23f', cyan: '#f2f5fb', pink: '#ffd23f',
  white: '#cbd3e6', gold: '#cbd3e6', green: '#7ee787', blue: '#79c0ff', teal: '#2dd4bf',
};
class HttpError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const graphemes = (s) => (segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s));
const isAscii = (s) => /^[\x00-\x7f]*$/.test(s);
const longEnough = (s) => (isAscii(s) ? s.length >= 4 : graphemes(s).length >= 2);
const hashStr = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h; };
function cleanToken(text) {
  return text
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}\u200c\u200d]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((x) => (/^\d/.test(x) ? '_' + x : x));
}
function buildLyricLines(words, start, end) {
  const groups = new Map();
  for (const w of words) {
    if (!groups.has(w.line)) groups.set(w.line, []);
    groups.get(w.line).push(w);
  }
  const out = [];
  for (const ws of groups.values()) {
    ws.sort((a, b) => a.time - b.time);
    if (ws[0].time < start || ws[0].time >= end - 1.0) continue;
    const subs = [];
    for (const w of ws) {
      const parts = cleanToken(w.text);
      if (!parts.length) continue;
      const dur = Math.max(w.end - w.time, 0.1);
      parts.forEach((text, k) => subs.push({
        text,
        time: w.time - start + (dur * k) / parts.length,
        end: w.time - start + (dur * (k + 1)) / parts.length,
      }));
    }
    if (subs.length) out.push(subs);
  }
  return out.sort((a, b) => a[0].time - b[0].time);
}
const T = (t, c, w) => ({ t, c, w });
const tx = (x) => (typeof x === 'string' ? x : x.text);
const wd = (x) => (typeof x === 'string' ? undefined : x);
const paint = (c) => (x) => T(tx(x), c, wd(x));
const kw = (t) => T(t, C.purple);
const id = paint(C.cyan);
const tealish = (s) => [...s].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 5 === 0;
const pr = (x) => T(tx(x), tealish(tx(x)) ? C.teal : C.pink, wd(x));
const fnm = paint(C.yellow);
const st = (x) => T(`'${tx(x)}'`, C.green, wd(x));
const nm = (t) => T(t, C.blue);
const p = (t) => T(t, C.white);
const cl = (t) => T(t, C.gold);
const ind = (n, ...tk) => [p(' '.repeat(n)), ...tk];
const ref = (...ws) => ws.flatMap((x, i) => (i ? [p('.'), pr(x)] : [id(x)]));
const camel = (...ws) => ws.map((x, i) => {
  if (!i || x[0] === '_') return x;
  const g = graphemes(x);
  const up = g[0].toUpperCase() + g.slice(1).join('');
  return up === x ? '_' + x : up; // aksara tanpa huruf kapital (Hangul, Hindi, Thai, dll)
}).join('');
const camelT = (a, b) => {
  const ws = [wd(a), wd(b)].filter(Boolean);
  return T(camel(tx(a), tx(b)), C.yellow, ws.length ? ws : undefined);
};
const FILLER = ['data', 'res', 'opts', 'ctx', 'item', 'args'];
function makePool(words, seed) {
  let i = 0;
  let f = seed;
  return {
    left: () => words.length - i,
    n: () => (i < words.length ? words[i++] : FILLER[f++ % FILLER.length]),
  };
}
const STMT3 = [
  (q) => [kw('await '), ...ref(q.n(), q.n()), cl('('), id(q.n()), cl(')')],
  (q) => [kw('const '), id(q.n()), p(' = '), ...ref(q.n(), q.n())],
  (q) => [...ref(q.n(), q.n()), p(' = '), id(q.n())],
  (q) => [...ref(q.n(), q.n()), cl('('), id(q.n()), cl(')')],
];
const STMT2 = [
  (q) => [kw('await '), ...ref(q.n(), q.n()), cl('()')],
  (q) => [kw('let '), id(q.n()), p(' = '), st(q.n())],
  (q) => [...ref(q.n(), q.n()), p(' = '), nm('1000')],
];
const STMT1 = [
  (q) => [kw('await '), id(q.n()), cl('()')],
  (q) => [id(q.n()), cl('()')],
];
let stmtCounter = 0;
function stmt(q) {
  const l = q.left();
  const set = l >= 3 ? STMT3 : l === 2 ? STMT2 : STMT1;
  return set[stmtCounter++ % set.length](q);
}
const BLOCKS = [
  (q) => {
    const L = [[kw('const '), id(q.n()), p(' = {')]];
    let j = 0;
    do {
      if (q.left() === 1) L.push(ind(2, pr(q.n()), p(',')));
      else L.push(ind(2, pr(q.n()), p(': '), j++ % 2 ? st(q.n()) : id(q.n()), p(',')));
    } while (q.left() > 0);
    L.push([p('}')]);
    return L;
  },
  (q) => {
    const L = [[kw('if '), p('('), ...ref(q.n(), q.n()), p(') {')]];
    do { L.push(ind(2, ...stmt(q))); } while (q.left() > 1);
    L.push([p('} '), kw('else'), p(' {')], ind(2, kw('return '), id(q.n())), [p('}')]);
    return L;
  },
  (q) => {
    const L = [[kw('try'), p(' {')]];
    do { L.push(ind(2, ...stmt(q))); } while (q.left() > 0);
    L.push([p('} '), kw('catch'), p(' {')], ind(2, kw('return '), nm('false')), [p('}')]);
    return L;
  },
  (q) => {
    const L = [[kw('function '), camelT(q.n(), q.n()), p('('), id(q.n()), p(') {')]];
    do { L.push(ind(2, ...stmt(q))); } while (q.left() > 1);
    L.push(ind(2, kw('return '), id(q.n())), [p('}')]);
    return L;
  },
  (q) => {
    const L = [[kw('for '), p('('), kw('const '), id(q.n()), kw(' of '), ...ref(q.n(), q.n()), p(') {')]];
    do { L.push(ind(2, ...stmt(q))); } while (q.left() > 0);
    L.push([p('}')]);
    return L;
  },
  (q) => {
    const L = [
      [kw('if '), p('('), id(q.n()), p(') {')],
      ind(2, kw('if '), p('('), ...ref(q.n(), q.n()), p(') {')),
    ];
    do { L.push(ind(4, ...stmt(q))); } while (q.left() > 0);
    L.push(ind(2, p('}')), [p('}')]);
    return L;
  },
];
const BLOCK_ORDER = [1, 0, 2, 5, 3, 4];
function toFuncName(title) {
  const w = String(title).normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean);
  if (!w.length) return 'song';
  const cap = (x) => { const g = graphemes(x); return g[0].toUpperCase() + g.slice(1).join('').toLowerCase(); };
  const n = w[0].toLowerCase() + w.slice(1).map(cap).join('');
  return /^\p{N}/u.test(n) ? '_' + n : n;
}
function assignTimes(lines) {
  const RATE = 0.045;
  const chars = [];
  lines.forEach((ln, li) => {
    ln.tokens.forEach((tok) => {
      if (tok.w) {
        const arr = Array.isArray(tok.w) ? tok.w : [tok.w];
        tok.t0 = Math.min(...arr.map((x) => x.time));
        tok.t1 = tok.t0 + clamp(Math.max(...arr.map((x) => x.end)) - tok.t0, 0.12, 0.6);
      }
      const gl = tok.g || (tok.g = graphemes(tok.t));
      for (let k = 0; k < gl.length; k++) {
        chars.push({ li, tok, time: tok.w ? tok.t0 + ((tok.t1 - tok.t0) * k) / gl.length : null });
      }
    });
  });
  let i = 0;
  while (i < chars.length) {
    if (chars[i].time !== null) { i++; continue; }
    let j = i;
    while (j < chars.length && chars[j].time === null) j++;
    const run = chars.slice(i, j);
    const prevT = i > 0 ? chars[i - 1].time : 0.2;
    const prevEnd = i > 0 ? chars[i - 1].tok.t1 : 0.2;
    const nextT = j < chars.length ? chars[j].time : null;
    const early = run.filter((c) => c.tok.role === 'tail');
    const late = run.filter((c) => c.tok.role === 'head');
    const mid = run.filter((c) => c.tok.role === 'mid');
    if (nextT === null) {
      let tc = prevEnd + 0.12;
      run.forEach((c) => { c.time = tc; tc += RATE * 1.3; });
    } else {
      if (mid.length) {
        const s0 = Math.max(prevT, nextT - mid.length * RATE);
        mid.forEach((c, k) => { c.time = s0 + ((nextT - s0) * k) / mid.length; });
      }
      const nG = early.length + late.length;
      if (nG) {
        const tStart = prevEnd + 0.08;
        if (nextT - tStart > nG * RATE) {
          early.forEach((c, k) => { c.time = tStart + k * RATE; });
          late.forEach((c, k) => { c.time = nextT - (late.length - k) * RATE; });
        } else {
          const base = Math.min(tStart, nextT);
          [...early, ...late].forEach((c, k) => { c.time = base + ((nextT - base) * k) / nG; });
        }
      }
    }
    i = j;
  }
  let prev = 0;
  for (const c of chars) {
    if (c.time === null || c.time < prev) c.time = prev;
    prev = c.time;
  }
  lines.forEach((ln) => { ln.ct = []; });
  chars.forEach((c) => lines[c.li].ct.push(c.time));
  lines.forEach((ln) => {
    const text = ln.tokens.map((t) => t.t).join('');
    ln.len = ln.tokens.reduce((a, t) => a + t.g.length, 0);
    ln.indent = text.length - text.trimStart().length;
    ln.gs = ln.tokens.flatMap((t) => t.g);
    const first = ln.ct[ln.indent];
    if (first !== undefined) for (let k = 0; k < ln.indent; k++) ln.ct[k] = first;
  });
  let nextStart = Infinity;
  for (let li = lines.length - 1; li >= 0; li--) {
    const ln = lines[li];
    ln.start = ln.len ? ln.ct[0] : nextStart;
    if (ln.len) nextStart = ln.start;
  }
}
function buildLines(lyricLines, funcName, artists) {
  // Instance serverless bisa dipakai ulang, jadi counter selalu direset.
  stmtCounter = 0;
  const fnTok = fnm(funcName);
  fnTok.hl = 'gold';
  const header = [[kw('async '), kw('function '), fnTok, cl('() {')]];
  header.forEach((tokens) => tokens.forEach((t) => { t.role = 'tail'; }));
  const vis = header.map((tokens) => ({ tokens }));
  let bi = 0;
  let prevBlock = false;
  lyricLines.forEach((ws, j) => {
    const gap = lyricLines[j + 1] ? lyricLines[j + 1][0].time - ws[0].time : 4;
    const q = makePool(ws, j);
    const isBlock = gap >= 2.6;
    let lns;
    if (isBlock) {
      lns = BLOCKS[BLOCK_ORDER[bi++ % BLOCK_ORDER.length]](q);
    } else {
      lns = [];
      do { lns.push(stmt(q)); } while (q.left() > 0);
    }
    lns = lns.map((x) => [p('  '), ...x]);
    const flat = lns.flat();
    if (j % 4 === 1) {
      const cand = flat.find((t) => t.w && t.c === C.pink && longEnough(t.t));
      if (cand) cand.hl = 'teal';
    }
    const wi = [];
    flat.forEach((t, k) => { if (t.w) wi.push(k); });
    flat.forEach((t, k) => {
      if (t.w) return;
      if (!wi.length) t.role = 'tail';
      else t.role = k < wi[0] ? 'head' : k > wi[wi.length - 1] ? 'tail' : 'mid';
    });
    if (j > 0 && (isBlock || prevBlock)) lns.unshift([]);
    lns.forEach((tokens) => vis.push({ tokens }));
    prevBlock = isBlock;
  });
  const lastWs = lyricLines[lyricLines.length - 1];
  const closing = [
    [p('  '), kw('return '), id(lastWs[lastWs.length - 1].text)],
    [p('}')],
  ];
  closing.forEach((tokens) => {
    tokens.forEach((t) => { t.role = 'tail'; });
    vis.push({ tokens });
  });
  assignTimes(vis);
  vis.forEach((ln) => {
    let a = 0;
    ln.spans = ln.tokens.map((tok) => {
      const sp = { tok, a, b: a + tok.g.length };
      a = sp.b;
      return sp;
    });
  });
  return vis;
}
// Mark a few lines as warnings/errors (squiggles and terminal output).
function buildDiagnostics(lines) {
  const cand = [];
  lines.forEach((ln, i) => {
    if (i < 4 || !ln.len) return;
    const sp = ln.spans.find((x) => x.tok.w && x.tok.c === C.pink && longEnough(x.tok.t));
    if (sp) cand.push({ i, tok: sp.tok });
  });
  if (cand.length < 2) return [];
  const pick = (r) => cand[Math.min(cand.length - 1, Math.floor(cand.length * r))];
  const plan = [['warn', 0.2], ['error', 0.5]];
  if (cand.length >= 6) plan.push(['warn', 0.78]);
  const WARN = [
    (n) => `'${n}' is declared but its value is never read. ts(6133)`,
    (n) => `'${n}' is deprecated. ts(6385)`,
  ];
  const ERR = [
    (n) => `Cannot find name '${n}'. ts(2304)`,
    (n) => `'${n}' is possibly 'undefined'. ts(18048)`,
    () => "Type 'string' is not assignable to type 'number'. ts(2322)",
  ];
  const used = new Set();
  const out = [];
  let w = 0, e = 0;
  plan.forEach(([kind, r]) => {
    const c = pick(r);
    if (used.has(c.i)) return;
    used.add(c.i);
    const ln = lines[c.i];
    const name = String(c.tok.t).replace(/['"]/g, '');
    out.push({
      line: c.i, tok: c.tok, kind,
      msg: (kind === 'warn' ? WARN[w++ % WARN.length] : ERR[e++ % ERR.length])(name),
      time: ln.ct[ln.len - 1] + 0.4,
    });
  });
  return out.sort((x, y) => x.time - y.time);
}
/* ------------------------------------------------------------------ */
/* Render video                                                        */
/* ------------------------------------------------------------------ */
function smoothDamp(cur, target, vel, smoothTime, dt) {
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = cur - target;
  const temp = (vel.v + omega * change) * dt;
  vel.v = (vel.v - omega * temp) * e;
  return target + (change + temp) * e;
}
function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
// Ukuran jendela editor dalam satuan dunia (bukan piksel layar).
const WIN_W = 1200, TITLE_H = 52, TAB_H = 64, CRUMB_H = 44;
const CODE_ROWS = 12, CODE_LH = 50, CODE_H = CODE_ROWS * CODE_LH;
const TERM_H = 170, STATUS_H = 40, SIDE_W = 250, GUT_W = 84;
const CODE_TOP = TITLE_H + TAB_H + CRUMB_H;
const TERM_TOP = CODE_TOP + CODE_H;
const STATUS_TOP = TERM_TOP + TERM_H;
const WIN_H = STATUS_TOP + STATUS_H;
const CODE_X = SIDE_W + GUT_W + 16;
const CODE_FONT = `bold 28px ${stackOf(family)}`;
const Z_FOLLOW = 1.6;
const Z_MID = 0.74;  // shot lebar tengah: area kode dan terminal
const Z_END = 0.52;  // shot akhir: hampir seluruh jendela
// Pose kamera: [rotasi, skew X, skew Y]. Berganti tiap beberapa detik agar sudut pandang tidak monoton.
const POSES = [[-0.05, -0.06, 0.0], [0.045, 0.055, 0.014], [-0.02, 0.045, -0.016], [0.06, -0.045, 0.012], [-0.035, -0.02, -0.012], [0.025, 0.07, 0.01]];
const font = (px, bold) => `${bold ? 'bold ' : ''}${px}px ${stackOf(bold ? family : familyReg)}`;
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
function makeSprite(rgb) {
  const c = createCanvas(64, 64);
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, `rgba(${rgb},1)`);
  gr.addColorStop(0.35, `rgba(${rgb},0.45)`);
  gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  return c;
}
function makeVignette() {
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(W / 2, H / 2, H * 0.22, W / 2, H / 2, H * 0.78);
  gr.addColorStop(0, 'rgba(0,0,0,0)');
  gr.addColorStop(1, 'rgba(0,0,0,0.72)');
  g.fillStyle = gr;
  g.fillRect(0, 0, W, H);
  return c;
}
async function renderVideo({ lines, diags, meta, audioFile, start, duration, out, deadline, isAborted = () => false, onProgress = () => {}, onCamera = () => {} }) {
  ensureFonts();
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'middle';
  ctx.font = CODE_FONT;
  const CW = ctx.measureText('M').width;
  // Posisi x tiap grapheme diukur dari font sebenarnya (huruf CJK lebar ganda, tanda Thai/Hindi lebar nol).
  const lineXs = (ln) => {
    if (ln.xs) return ln.xs;
    const xs = new Array(ln.len + 1);
    xs[0] = 0;
    if (isAscii(ln.gs.join(''))) {
      for (let i = 1; i <= ln.len; i++) xs[i] = i * CW;
    } else {
      ctx.font = CODE_FONT;
      let acc = '';
      for (let i = 1; i <= ln.len; i++) { acc += ln.gs[i - 1]; xs[i] = ctx.measureText(acc).width; }
    }
    ln.xs = xs;
    return xs;
  };
  const fitTxt = (s, maxW, px) => {
    ctx.font = font(px, false);
    if (ctx.measureText(s).width <= maxW) return s;
    const g = graphemes(s);
    while (g.length > 1 && ctx.measureText(g.join('') + '\u2026').width > maxW) g.pop();
    return g.join('').trimEnd() + '\u2026';
  };
  // Kumpulan pasangan kata dari lirik, untuk daftar saran autocomplete.
  const bigrams = [];
  lines.forEach((ln, li) => {
    const ws = ln.tokens.filter((t) => t.w).map((t) => String(t.t).replace(/^'|'$/g, ''));
    for (let i = 0; i + 1 < ws.length; i++) if (ws[i] && ws[i + 1]) bigrams.push({ label: `${ws[i]}_${ws[i + 1]}`, li });
  });
  const DETAILS = ['unknown', 'string', 'any'];
  const txt = (s, x, y, px, color, align, bold) => {
    ctx.font = font(px, bold);
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.fillText(s, x, y);
  };
  const badge = (x, y, bg, fg) => {
    ctx.fillStyle = bg;
    rrect(ctx, x, y - 13, 36, 26, 7);
    ctx.fill();
    txt('TS', x + 18, y, 14, fg, 'center', true);
  };
  const squiggle = (x0, x1, y, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    let up = true;
    for (let x = x0; x < x1; x += 5) {
      ctx.lineTo(Math.min(x + 2.5, x1), y + (up ? -3 : 3));
      up = !up;
    }
    ctx.stroke();
  };
  // Ukuran tab (statis)
  ctx.font = font(22, true);
  const nameW = ctx.measureText(meta.file).width;
  ctx.font = font(22, false);
  const otherName = `${meta.artistCamel}.ts`;
  const otherW = ctx.measureText(otherName).width;
  const actTabW = 18 + 36 + 12 + nameW + 34;
  const othTabW = 18 + 36 + 12 + otherW + 20;
  const endT = Math.max(duration - 3.6, duration * 0.6);
  // Diagnostik yang muncul terlalu dekat fase "jalankan" dibuang agar tidak numpang lewat.
  diags = diags.filter((d) => d.time < endT - 0.6);
  const diagMap = new Map(diags.map((d) => [d.line, d]));
  const liveDiag = (i, t, done) => {
    const d = diagMap.get(i);
    return d && !done && d.time <= t ? d : null;
  };
  // Latar: partikel dan vinyet
  const sprites = [makeSprite('255,150,50'), makeSprite('255,215,100')];
  const vignette = makeVignette();
  const rand = rng(7);
  const particles = Array.from({ length: 38 }, () => ({
    x: rand() * W, y: rand() * H, r: 3 + rand() * 9, vy: 6 + rand() * 16,
    ph: rand() * 6.28, sp: 0.6 + rand() * 1.6, k: rand() < 0.7 ? 0 : 1,
  }));
  // Jadwal kamera: intro lebar, beberapa shot lebar, dan fase "jalankan" di akhir.
  // [mulai, selesai, level]: 1 = shot tengah, 2 = shot akhir
  const wideWins = [[0, 0.9, 1], [endT - 0.3, duration + 5, 2]];
  if (duration >= 14) wideWins.push([duration * 0.36, duration * 0.36 + 2.4, 1], [duration * 0.7, duration * 0.7 + 2.4, 1]);
  // Terminal
  const termTabs = ['PROBLEMS', 'OUTPUT', 'TERMINAL', 'CONSOLE'];
  ctx.font = font(15, true);
  const termX = [];
  let tcur = SIDE_W + 26;
  termTabs.forEach((s) => { termX.push(tcur); tcur += ctx.measureText(s).width + 34; });
  const cmdText = `bun run ${meta.file}`;
  const termRows = (t) => {
    if (t >= endT) {
      const n = Math.max(0, Math.floor((t - endT - 0.25) / 0.045));
      const rows = [{ cmd: cmdText.slice(0, n), caret: n < cmdText.length }];
      if (t >= endT + 0.25 + cmdText.length * 0.045 + 0.3) rows.push({ ok: true });
      return rows;
    }
    return diags.filter((d) => d.time <= t).slice(-3).map((d) => ({ d }));
  };
  // State animasi
  // Kamera memakai dua tahap smoothing berantai agar percepatan tidak melonjak saat target berubah.
  const mk = (v0) => ({ a: v0, b: v0, va: { v: 0 }, vb: { v: 0 } });
  const smooth2 = (st, target, dt, t1, t2) => {
    st.a = smoothDamp(st.a, target, st.va, t1, dt);
    st.b = smoothDamp(st.b, st.a, st.vb, t2, dt);
    return st.b;
  };
  const smoothstep = (x) => { const c = clamp(x); return c * c * (3 - 2 * c); };
  const sWide = mk(1);
  const sScroll = mk(0), sCamX = mk(WIN_W / 2), sCamY = mk(WIN_H / 2);
  const sRot = mk(POSES[0][0]), sKx = mk(POSES[0][1]), sKy = mk(POSES[0][2]);
  const velB = { v: 0 };
  let scrollY = 0, bar = 0, wide = 1, camX = WIN_W / 2, camY = WIN_H / 2;
  let poseRot = POSES[0][0], poseKx = POSES[0][1], poseKy = POSES[0][2];
  let poseIdx = 0;
  let calmFor = 0;
  let lastLvl = 1, zoomScale = 1;
  let active = 0;
  // draw=false: hanya memajukan state animasi (kamera, scroll) tanpa menggambar.
  function drawScene(t, dt, draw = true) {
    const done = t >= endT;
    while (active + 1 < lines.length && lines[active + 1].start <= t) active++;
    const aLine = lines[active];
    let typed = 0;
    while (typed < aLine.len && aLine.ct[typed] <= t) typed++;
    scrollY = smooth2(sScroll, Math.max(0, (active + 1) * CODE_LH - (CODE_H - CODE_LH * 1.3)), dt, 0.14, 0.22);
    bar = smoothDamp(bar, active, velB, 0.08, dt);
    const xsA = lineXs(aLine);
    const caretX = CODE_X + xsA[typed];
    const caretY = CODE_TOP + active * CODE_LH - scrollY + CODE_LH / 2;
    // Kamera mengikuti caret dengan sedikit look-ahead.
    camX = smooth2(sCamX, caretX + CW * 3, dt, 0.18, 0.28);
    camY = smooth2(sCamY, caretY, dt, 0.16, 0.26);
    let lvl = 0;
    for (const r of wideWins) if (t >= r[0] && t < r[1]) lvl = Math.max(lvl, r[2]);
    // Zoom: dua tahap smoothing berantai (tanpa overshoot), mulai dan berhenti dengan lembut, tidak bergoyang.
    // Lompatan besar (misalnya dari zoom dekat langsung ke shot akhir) dibuat lebih lambat agar lajunya sama.
    if (lvl !== lastLvl) { zoomScale = Math.abs(lvl - lastLvl) > 1.5 ? 1.5 : 1; lastLvl = lvl; }
    wide = smooth2(sWide, lvl, dt, 0.34 * zoomScale, 0.44 * zoomScale);
    const FOLLOW = { z: Z_FOLLOW, wx: camX, wy: camY, sx: W * 0.64, sy: H * 0.42 };
    // Shot lebar dikunci (tanpa napas atau hanyut) agar zoom tidak terlihat bergoyang.
    const MID = { z: Z_MID, wx: SIDE_W + (WIN_W - SIDE_W) / 2, wy: (CODE_TOP + STATUS_TOP) / 2 + 20, sx: W / 2, sy: H * 0.46 };
    const END = { z: Z_END, wx: WIN_W / 2 + 30, wy: WIN_H / 2, sx: W / 2, sy: H * 0.46 };
    // uz: porsi zoom, up: porsi geser fokus (menyusul zoom, monoton).
    const mix = (A, B, uz) => {
      const up = smoothstep((uz - 0.12) / 0.88);
      return {
        z: Math.exp(Math.log(A.z) * (1 - uz) + Math.log(B.z) * uz),
        wx: A.wx + (B.wx - A.wx) * up, wy: A.wy + (B.wy - A.wy) * up,
        sx: A.sx + (B.sx - A.sx) * up, sy: A.sy + (B.sy - A.sy) * up,
      };
    };
    const v = clamp(wide, 0, 2);
    const cm = v <= 1 ? mix(FOLLOW, MID, v) : mix(MID, END, v - 1);
    const k = clamp(wide);
    const z = cm.z, fwx = cm.wx, fwy = cm.wy, fsx = cm.sx, fsy = cm.sy;
    // Pose (sudut miring) berganti tiap ~4.5 detik, tetapi hanya saat zoom sedang diam.
    const wantPose = Math.floor(t / 4.5) % POSES.length;
    const calm = Math.abs(sWide.b - lvl) < 0.01 && Math.abs(sWide.vb.v) < 0.02;
    calmFor = calm ? calmFor + dt : 0;
    // Jangan ganti pose jika ada zoom yang akan dimulai atau selesai dalam 2,6 detik ke depan.
    const zoomSoon = wideWins.some((r) => (r[0] > t && r[0] - t < 2.6) || (r[1] > t && r[1] - t < 2.6));
    if (wantPose !== poseIdx && calmFor > 0.5 && !zoomSoon) poseIdx = wantPose;
    const pose = POSES[poseIdx];
    poseRot = smooth2(sRot, pose[0], dt, 0.7, 0.8);
    poseKx = smooth2(sKx, pose[1], dt, 0.7, 0.8);
    poseKy = smooth2(sKy, pose[2], dt, 0.7, 0.8);
    const rot = poseRot, skew = poseKx, sky = poseKy;
    onCamera(t, z, rot, skew);
    if (!draw) return;
    // Latar
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#07080c');
    bg.addColorStop(1, '#030305');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    for (const q of particles) {
      const y = (((q.y - q.vy * t) % H) + H) % H;
      ctx.globalAlpha = 0.12 + 0.38 * (0.5 + 0.5 * Math.sin(t * q.sp + q.ph));
      ctx.drawImage(sprites[q.k], q.x - q.r, y - q.r, q.r * 2, q.r * 2);
    }
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(fsx, fsy);
    ctx.rotate(rot);
    ctx.transform(1, sky, skew, 1, 0, 0);
    ctx.scale(z, z);
    ctx.translate(-fwx, -fwy);
    // Jendela
    ctx.save();
    rrect(ctx, 0, 0, WIN_W, WIN_H, 16);
    ctx.fillStyle = '#0a0c11';
    ctx.fill();
    ctx.clip();
    // Title bar
    ctx.fillStyle = '#0d1017';
    ctx.fillRect(0, 0, WIN_W, TITLE_H);
    ctx.fillStyle = '#171c29';
    ctx.fillRect(0, TITLE_H - 1, WIN_W, 1);
    txt(meta.windowTitle, WIN_W / 2, TITLE_H / 2, 20, '#8b95b3', 'center');
    // Sidebar
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(0, TITLE_H, SIDE_W, STATUS_TOP - TITLE_H);
    ctx.fillStyle = '#10141d';
    ctx.fillRect(0, TITLE_H, 54, STATUS_TOP - TITLE_H);
    ctx.fillStyle = '#ffd23f';
    ctx.fillRect(0, TITLE_H + 20, 3, 36);
    for (let j = 0; j < 5; j++) {
      ctx.fillStyle = j === 0 ? '#8b95b3' : '#363e58';
      rrect(ctx, 15, TITLE_H + 26 + j * 54, 24, 24, 6);
      ctx.fill();
    }
    txt('EXPLORER', 72, TITLE_H + 30, 14, '#6b7694', 'left', true);
    txt(`\u25be ${meta.artistSlug.toUpperCase()}`, 72, TITLE_H + 66, 17, '#aab4d0', 'left', true);
    txt('\u25be src', 90, TITLE_H + 102, 17, '#8b95b3');
    ctx.fillStyle = 'rgba(255,210,63,0.10)';
    ctx.fillRect(54, TITLE_H + 120, SIDE_W - 54, 34);
    badge(106, TITLE_H + 137, '#2dd4bf', '#06201c');
    txt(meta.file.length > 11 ? meta.file.slice(0, 10) + '\u2026' : meta.file, 150, TITLE_H + 137, 16, '#e6edf7');
    badge(106, TITLE_H + 173, '#4a5680', '#cfd6e6');
    txt(otherName.length > 11 ? otherName.slice(0, 10) + '\u2026' : otherName, 150, TITLE_H + 173, 16, '#7d89aa');
    // Tab
    ctx.fillStyle = '#0d1017';
    ctx.fillRect(SIDE_W, TITLE_H, WIN_W - SIDE_W, TAB_H);
    ctx.fillStyle = '#0b0d13';
    ctx.fillRect(SIDE_W, TITLE_H, actTabW, TAB_H);
    ctx.save();
    ctx.shadowColor = '#ffd23f';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#ffd23f';
    ctx.fillRect(SIDE_W, TITLE_H, actTabW, 3);
    ctx.restore();
    const tmid = TITLE_H + TAB_H / 2 + 2;
    badge(SIDE_W + 18, tmid, '#2dd4bf', '#06201c');
    txt(meta.file, SIDE_W + 66, tmid, 22, '#ffffff', 'left', true);
    if (!done) {
      ctx.fillStyle = '#ffd23f';
      ctx.beginPath();
      ctx.arc(SIDE_W + 66 + nameW + 18, tmid, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    badge(SIDE_W + actTabW + 18, tmid, '#4a5680', '#cfd6e6');
    txt(otherName, SIDE_W + actTabW + 66, tmid, 22, '#7d89aa');
    // Breadcrumb
    const cy = TITLE_H + TAB_H + CRUMB_H / 2;
    ctx.fillStyle = '#0b0d13';
    ctx.fillRect(SIDE_W, TITLE_H + TAB_H, WIN_W - SIDE_W, CRUMB_H);
    let bx = SIDE_W + 24;
    const crumbs = ['src', meta.artistCamel, meta.file];
    ctx.font = font(19, false);
    crumbs.forEach((part) => {
      txt(part, bx, cy, 19, '#7d89aa');
      bx += ctx.measureText(part).width;
      txt('  \u203a  ', bx, cy, 19, '#4b5575');
      bx += ctx.measureText('  \u203a  ').width;
    });
    txt('\u0192', bx, cy, 19, '#ffd23f', 'left', true);
    txt(` ${meta.funcName}`, bx + 12, cy, 19, '#ffd23f');
    // Area kode
    ctx.save();
    ctx.beginPath();
    ctx.rect(SIDE_W, CODE_TOP, WIN_W - SIDE_W, CODE_H);
    ctx.clip();
    ctx.fillStyle = '#0b0d13';
    ctx.fillRect(SIDE_W, CODE_TOP, WIN_W - SIDE_W, CODE_H);
    const yc = (i) => CODE_TOP + i * CODE_LH - scrollY + CODE_LH / 2;
    const i0 = Math.max(0, Math.floor(scrollY / CODE_LH) - 1);
    const i1 = Math.min(lines.length - 1, i0 + CODE_ROWS + 2);
    // Baris aktif
    const ya = yc(bar);
    ctx.fillStyle = 'rgba(255,205,70,0.07)';
    ctx.fillRect(SIDE_W, ya - CODE_LH / 2, WIN_W - SIDE_W, CODE_LH);
    ctx.fillStyle = 'rgba(255,210,63,0.45)';
    ctx.fillRect(SIDE_W, ya - CODE_LH / 2, WIN_W - SIDE_W, 1.5);
    ctx.fillRect(SIDE_W, ya + CODE_LH / 2 - 1.5, WIN_W - SIDE_W, 1.5);
    for (let i = i0; i <= i1; i++) {
      const ln = lines[i];
      const y = yc(i);
      const dg = liveDiag(i, t, done);
      if (dg && dg.kind === 'error') {
        ctx.fillStyle = 'rgba(255,70,70,0.15)';
        ctx.fillRect(SIDE_W, y - CODE_LH / 2, WIN_W - SIDE_W, CODE_LH);
      }
      const n = i < active ? ln.len : i === active ? typed : 0;
      if (n <= 0) continue;
      const xs = lineXs(ln);
      ctx.font = CODE_FONT;
      ctx.textAlign = 'left';
      ctx.globalAlpha = 1 - (1 - k) * Math.min(0.55, Math.abs(i - bar) * 0.07);
      ctx.fillStyle = 'rgba(160,185,255,0.10)';
      for (let g = 0; g < ln.indent / 2; g++) ctx.fillRect(CODE_X + g * 2 * CW + 1, y - CODE_LH / 2, 1.5, CODE_LH);
      for (const sp of ln.spans) {
        if (sp.a >= n) break;
        const tok = sp.tok;
        const full = n >= sp.b;
        if (tok.hl && full) {
          const teal = tok.hl === 'teal';
          rrect(ctx, CODE_X + xs[sp.a] - 3, y - CODE_LH * 0.34, xs[sp.b] - xs[sp.a] + 6, CODE_LH * 0.68, 6);
          ctx.fillStyle = teal ? 'rgba(45,212,191,0.24)' : 'rgba(255,210,63,0.20)';
          ctx.fill();
          ctx.strokeStyle = teal ? 'rgba(45,212,191,0.55)' : 'rgba(255,210,63,0.5)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.fillStyle = tok.c;
        if (i === active) { ctx.shadowColor = tok.c; ctx.shadowBlur = 12; }
        ctx.fillText(full ? tok.t : tok.g.slice(0, n - sp.a).join(''), CODE_X + xs[sp.a], y);
        ctx.shadowBlur = 0;
        if (dg && sp.tok === dg.tok && full) {
          squiggle(CODE_X + xs[sp.a], CODE_X + xs[sp.b], y + CODE_LH * 0.3, dg.kind === 'error' ? '#ff4d4d' : '#ffc83d');
        }
      }
      if (dg && n >= ln.len) {
        const bxx = CODE_X + xs[ln.len] + 26;
        const label = dg.kind === 'error' ? 'error' : 'warn';
        if (bxx + 80 < WIN_W - 12) {
          const col = dg.kind === 'error' ? '255,77,77' : '255,200,60';
          rrect(ctx, bxx, y - 14, 70, 28, 14);
          ctx.fillStyle = `rgba(${col},0.18)`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${col},0.6)`;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          txt(label, bxx + 35, y, 15, `rgb(${col})`, 'center', true);
        }
      }
      ctx.globalAlpha = 1;
    }
    // Caret
    {
      const lastT = typed > 0 ? aLine.ct[typed - 1] : -1;
      if (t - lastT < 0.4 || Math.floor(t * 2) % 2 === 0) {
        ctx.save();
        ctx.shadowColor = '#ffd23f';
        ctx.shadowBlur = 18;
        ctx.fillStyle = '#ffe27a';
        ctx.fillRect(caretX + 1, yc(active) - CODE_LH * 0.36, 3.5, CODE_LH * 0.72);
        ctx.restore();
      }
    }
    // Gutter
    ctx.fillStyle = '#0b0d13';
    ctx.fillRect(SIDE_W, CODE_TOP, GUT_W, CODE_H);
    ctx.fillStyle = 'rgba(120,150,230,0.10)';
    ctx.fillRect(SIDE_W + GUT_W - 1, CODE_TOP, 1, CODE_H);
    for (let i = i0; i <= Math.min(i1, active); i++) {
      const y = yc(i);
      const dg = liveDiag(i, t, done);
      if (lines[i].len > 0) {
        ctx.fillStyle = dg ? (dg.kind === 'error' ? '#ff4d4d' : '#ffc83d') : '#3fb950';
        ctx.fillRect(SIDE_W + 8, y - CODE_LH * 0.36, 4, CODE_LH * 0.72);
      }
      txt(String(i + 1), SIDE_W + GUT_W - 18, y, 19, i === active ? '#dbe3f5' : '#4b5575', 'right');
    }
    ctx.restore();
    // Terminal
    ctx.fillStyle = '#090b10';
    ctx.fillRect(SIDE_W, TERM_TOP, WIN_W - SIDE_W, TERM_H);
    ctx.fillStyle = '#1d2233';
    ctx.fillRect(SIDE_W, TERM_TOP, WIN_W - SIDE_W, 1.5);
    ctx.font = font(15, true);
    termTabs.forEach((s, j) => {
      const on = j === 2;
      txt(s, termX[j], TERM_TOP + 24, 15, on ? '#ffffff' : '#6b7694', 'left', true);
      if (on) {
        ctx.fillStyle = '#ffd23f';
        ctx.fillRect(termX[j], TERM_TOP + 40, ctx.measureText(s).width, 2);
      }
    });
    termRows(t).forEach((r, j) => {
      const y = TERM_TOP + 70 + j * 36;
      if (r.d) {
        const err = r.d.kind === 'error';
        txt(err ? 'error' : 'warn', SIDE_W + 26, y, 20, err ? '#ff6b3d' : '#ffc83d', 'left', true);
        txt(fitTxt(`Ln ${r.d.line + 1}: ${r.d.msg}`, WIN_W - (SIDE_W + 120) - 24, 20), SIDE_W + 120, y, 20, '#b5bfd8');
      } else if (r.cmd !== undefined) {
        txt('\u2192', SIDE_W + 26, y, 22, '#ffd23f', 'left', true);
        txt(r.cmd, SIDE_W + 62, y, 22, '#ffffff', 'left', true);
        if (r.caret) {
          ctx.font = font(22, true);
          ctx.fillStyle = '#ffe27a';
          ctx.fillRect(SIDE_W + 62 + ctx.measureText(r.cmd).width + 2, y - 11, 3, 22);
        }
      } else if (r.ok) {
        txt('\u2713 done - 0 errors', SIDE_W + 26, y, 22, '#3fb950', 'left', true);
      }
    });
    // Status bar
    ctx.fillStyle = '#d99a12';
    ctx.fillRect(0, STATUS_TOP, WIN_W, STATUS_H);
    const live = done ? [] : diags.filter((d) => d.time <= t);
    const errs = live.filter((d) => d.kind === 'error').length;
    const warns = live.length - errs;
    txt(`${errs} ${errs === 1 ? 'error' : 'errors'}   ${warns} ${warns === 1 ? 'warning' : 'warnings'}`, 20, STATUS_TOP + STATUS_H / 2, 17, '#1a1200', 'left', true);
    txt(`Ln ${active + 1}, Col ${typed + 1}      UTF-8      TypeScript`, WIN_W - 20, STATUS_TOP + STATUS_H / 2, 17, '#1a1200', 'right', true);
    // Autocomplete popup (IntelliSense) di bawah caret saat sebuah kata sedang diketik
    if (!done && typed > 0 && typed < aLine.len) {
      const sp = aLine.spans.find((q) => typed > q.a && typed < q.b);
      if (sp && sp.tok.w && longEnough(sp.tok.t)) {
        const h = hashStr(`${sp.tok.t}:${active}:${sp.a}`);
        const cands = bigrams.filter((b) => b.li < active);
        if (h % 100 < 55 && cands.length >= 2) {
          const c1 = cands[h % cands.length];
          const c2 = cands[(h * 7 + 3) % cands.length];
          const items = [{ label: c1.label, kind: 'var', sel: true, detail: DETAILS[h % 3] }];
          if (c2.label !== c1.label) items.push({ label: `${c2.label}()`, kind: 'fn' });
          if (h % 3 === 0) items.push({ label: String(sp.tok.t).replace(/^'|'$/g, ''), kind: 'var' });
          const px = CODE_X + xsA[sp.a] - 14;
          const py = yc(active) + CODE_LH / 2 + 6;
          const fade = clamp((t - aLine.ct[sp.a]) / 0.12);
          const rowH = 44;
          ctx.font = font(22, false);
          const labelW = Math.max(...items.map((it) => ctx.measureText(it.label).width));
          const pw = Math.max(340, 48 + labelW + 120);
          const ph = items.length * rowH + 8;
          ctx.save();
          ctx.globalAlpha = fade;
          ctx.shadowColor = 'rgba(0,0,0,0.65)';
          ctx.shadowBlur = 26;
          ctx.shadowOffsetY = 8;
          rrect(ctx, px, py, pw, ph, 9);
          ctx.fillStyle = '#121826';
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;
          ctx.strokeStyle = '#2d3a57';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          items.forEach((it, j) => {
            const ry = py + 4 + j * rowH;
            if (it.sel) {
              rrect(ctx, px + 4, ry, pw - 8, rowH, 6);
              ctx.fillStyle = '#1d3557';
              ctx.fill();
            }
            ctx.fillStyle = it.kind === 'fn' ? '#8b95b3' : '#58a6ff';
            rrect(ctx, px + 16, ry + rowH / 2 - 8, 16, 16, 3);
            ctx.fill();
            txt(it.label, px + 46, ry + rowH / 2, 22, it.sel ? '#ffffff' : '#9aa4c0', 'left', false);
            if (it.detail) txt(it.detail, px + pw - 16, ry + rowH / 2, 16, '#6b7694', 'right');
          });
          ctx.restore();
        }
      }
    }
    ctx.restore(); // clip jendela
    rrect(ctx, 0, 0, WIN_W, WIN_H, 16);
    ctx.strokeStyle = 'rgba(120,150,230,0.28)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore(); // kamera
    ctx.drawImage(vignette, 0, 0);
    ctx.textAlign = 'left';
  }
  // ffmpeg
  const args = ['-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', 'pipe:0'];
  if (audioFile) {
    args.push('-ss', String(start), '-i', audioFile, '-map', '0:v', '-map', '1:a',
      '-af', `afade=t=out:st=${Math.max(0, duration - 1)}:d=1`, '-c:a', 'aac', '-b:a', '128k');
  }
  args.push('-t', String(duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);
  const ff = spawn(ffmpegPath, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let errLog = '';
  ff.stderr.on('data', (d) => { errLog = (errLog + d).slice(-2000); });
  ff.stdin.on('error', () => {});
  const closed = new Promise((resolve, reject) => {
    ff.on('error', reject);
    ff.on('close', (code) => (code === 0
      ? resolve()
      : reject(new Error('ffmpeg gagal: ' + errLog.slice(-300)))));
  });
  let failed = null;
  closed.catch((e) => { failed = e; });
  const total = Math.min(Math.round(duration * FPS), setting.maxFrames || Infinity);
  const tStart = Date.now();
  let dupe = 1;
  let lastBuf = null;
  // Motion blur: beberapa sub-frame dirata-ratakan agar gerak kamera terlihat halus.
  let N = Math.max(1, Math.min(4, Math.round(setting.motionBlur || 1)));
  const accCanvas = createCanvas(W, H);
  const accCtx = accCanvas.getContext('2d');
  for (let f = 0; f < total; f++) {
    if (failed) throw failed;
    if (f % 30 === 0) onProgress(f / total);
    if (f % 60 === 0) {
      // Paksa GC agar memori native (ImageData per frame) cepat dilepas, lalu cek batas memori.
      if (typeof global.gc === 'function') global.gc();
      const mu = process.memoryUsage();
      const mb = mu.rss / 1048576;
      if (f % 300 === 0) {
        console.log(`[render] frame ${f}/${total} rss=${Math.round(mb)}MB heap=${Math.round(mu.heapUsed / 1048576)}MB ext=${Math.round(mu.external / 1048576)}MB buf=${Math.round(mu.arrayBuffers / 1048576)}MB`);
      }
      if (mb > setting.renderMemoryMB) {
        ff.kill('SIGKILL');
        throw new HttpError(`Memori render melebihi batas (${Math.round(mb)} MB). Coba potongan lebih pendek atau naikkan renderMemoryMB.`, 503);
      }
    }
    if (isAborted()) {
      ff.kill('SIGKILL');
      throw new HttpError('Dibatalkan oleh klien', 499);
    }
    if (Date.now() > deadline - 30000) {
      ff.kill('SIGKILL');
      throw new HttpError('Waktu pemrosesan hampir habis. Coba potongan yang lebih pendek.', 504);
    }
    // Jika render terlalu lambat, render tiap 2-4 frame lalu gandakan (FPS efektif turun).
    if (f === 45) {
      const per = (Date.now() - tStart) / 46;
      const need = per * (total - 46);
      const room = deadline - Date.now() - 50000;
      if (need > room) {
        let nd = need;
        if (N > 1) { nd = need / N; N = 1; } // matikan motion blur lebih dulu
        if (nd > room) dupe = Math.min(4, Math.max(2, Math.ceil(nd / Math.max(room, 5000))));
      }
    }
    let buf = lastBuf;
    if (!(dupe > 1 && f % dupe !== 0 && lastBuf)) {
      const tf = f / FPS;
      const dtf = dupe / FPS;
      let sctx = ctx;
      if (N === 1) {
        drawScene(tf, dtf);
      } else {
        // Rana terbuka selama `shutter` bagian dari satu frame; state dimajukan sebelum jendela rana.
        const sh = Math.min(1, Math.max(0.1, setting.motionShutter || 0.6));
        const t0 = tf + ((1 - sh) * dtf) / 2;
        drawScene(Math.max(0, t0), (1 - sh) * dtf, false);
        for (let i = 0; i < N; i++) {
          drawScene(Math.max(0, t0 + ((i + 0.5) / N) * sh * dtf), (sh * dtf) / N);
          accCtx.globalAlpha = i === 0 ? 1 : 1 / (i + 1);
          accCtx.drawImage(canvas, 0, 0);
        }
        accCtx.globalAlpha = 1;
        sctx = accCtx;
      }
      const img = sctx.getImageData(0, 0, W, H);
      buf = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
      lastBuf = buf;
    }
    if (!ff.stdin.write(buf)) {
      await Promise.race([new Promise((r) => ff.stdin.once('drain', r)), closed]);
    }
  }
  ff.stdin.end();
  await closed;
}
module.exports = {
  HttpError, ffmpegPath, hasFfmpeg, FONT_FILE,
  buildLyricLines, buildLines, buildDiagnostics, renderVideo, toFuncName,
};
