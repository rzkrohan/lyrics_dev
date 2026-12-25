const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');
const { fork, execFile } = require('child_process');
const setting = require('../setting');
const { createQueue } = require('../Library/Queue');
const { HttpError, ffmpegPath, hasFfmpeg, FONT_FILE, buildLyricLines, buildLines, buildDiagnostics, renderVideo, toFuncName } = require('../Library/Render');
const queue = createQueue(setting.maxConcurrent, setting.maxQueue);
const { uploadFile, extractUrl } = require('../Library/Upload');
const { COOKIE_KEY, parseCookies } = require('../Library/Cookie');
const CREATOR = 'rizkyrohan';
const SPOTIFY_API = setting.spotifyApi;
const MAX_LEN = Math.min(setting.maxLen, setting.maxFrames / setting.fps);
const BUDGET_MS = setting.budgetMs;
const RANGE = /(\d+(?::\d+)+(?:\.\d+)?)\s*-\s*(\d+(?::\d+)+(?:\.\d+)?)/;
function parseRequest(params) {
  let query = String(params.q || params.title || params.judul || '');
  const rangeText = String(params.duration || params.durasi || '').trim();
  let m = rangeText ? rangeText.match(RANGE) : null;
  if (rangeText && !m) throw new HttpError('Format durasi salah. Contoh: 00:00 - 00:30');
  if (!m) {
    m = query.match(RANGE);
    if (m) query = query.replace(m[0], ' ');
  }
  query = query.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
  if (!query) throw new HttpError('Parameter q (judul lagu) wajib diisi');
  return { query, fromArg: m ? m[1] : null, toArg: m ? m[2] : null };
}
const toSec = (s) => {
  const p = s.split(':').map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
};
const pad = (n) => String(Math.floor(n)).padStart(2, '0');
const fmtTime = (sec) => `${pad(sec / 60)}:${pad(sec % 60)}`;
async function findSong(q, key) {
  let data;
  try {
    ({ data } = await axios.get(SPOTIFY_API, { params: { key, q }, timeout: 20000 }));
  } catch (e) {
    const code = e.response && e.response.status;
    const msg = e.response && e.response.data && e.response.data.message;
    if (code === 401 || code === 403) throw new HttpError(msg || 'API key tidak valid', 401);
    if (code === 429) throw new HttpError(msg || 'Limit API key habis', 429);
    throw e;
  }
  const r = data && data.result;
  if (data && data.status === false && /key|limit|quota/i.test(String(data.message || data.result || ''))) {
    throw new HttpError(String(data.message || data.result), 401);
  }
  if (!data || !data.status || !r || !r.success) throw new Error('Lagu tidak ditemukan');
  const info = r.result || {};
  const s = r.search || {};
  return {
    title: info.title || s.title,
    artist: info.artist || s.artist,
    download: info.download,
  };
}
async function downloadAudio(url, file, signal) {
  const res = await axios.get(url, {
    responseType: 'stream',
    timeout: 30000,
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  await new Promise((ok, fail) => {
    const w = fs.createWriteStream(file);
    res.data.pipe(w);
    w.on('finish', ok);
    w.on('error', fail);
    res.data.on('error', fail);
  });
  if (fs.statSync(file).size < 10000) throw new Error('File audio kosong');
}
const parseTotalSeconds = (d) => {
  if (typeof d === 'number') return d > 10000 ? d / 1000 : d;
  const m = String(d || '').match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (m) return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + parseFloat(m[3]);
  return Number(d) || 0;
};
async function fetchLyricsHost(host, title, artist, signal) {
  const { data } = await axios.get(`${String(host).replace(/\/+$/, '')}/v2/lyrics/get`, {
    params: { title, artist, source: setting.lyricsSource },
    timeout: setting.lyricsTimeoutMs,
    signal,
  });
  if (!data || !Array.isArray(data.lyrics) || !data.lyrics.length) throw new Error('kosong');
  return data;
}
function queryLyricsHosts(title, artist) {
  return new Promise((resolve) => {
    const hosts = setting.lyricsHosts || [];
    if (!hosts.length) return resolve(null);
    const ac = new AbortController();
    let pending = hosts.length;
    let best = null;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      ac.abort();
      resolve(r);
    };
    hosts.forEach((host) => {
      fetchLyricsHost(host, title, artist, ac.signal)
        .then((data) => {
          if (String(data.type).toLowerCase() === 'word') finish(data);
          else if (!best) best = data;
        })
        .catch(() => {})
        .finally(() => { if (--pending === 0) finish(best); });
    });
  });
}
function lyricsToWords(data) {
  const type = String(data.type || '').toLowerCase();
  const words = [];
  const lineTexts = [];
  const syllables = data.lyrics.flatMap((l) => (Array.isArray(l.syllabus) ? l.syllabus : []));
  const spaced = syllables.length > 0 && syllables.filter((x) => /\s/.test(String(x.text))).length / syllables.length >= 0.15;
  data.lyrics.forEach((line, idx) => {
    const lineNo = idx + 1;
    const text = String(line.text || '').trim();
    if (text) lineTexts.push(text);
    const syl = (Array.isArray(line.syllabus) ? line.syllabus : [])
      .filter((x) => x && x.text !== undefined && Number.isFinite(Number(x.time)));
    if (type === 'word' && syl.length) {
      const endOf = (x, i) => {
        const t = Number(x.time) / 1000;
        if (Number.isFinite(Number(x.duration)) && Number(x.duration) > 0) return t + Number(x.duration) / 1000;
        return syl[i + 1] ? Number(syl[i + 1].time) / 1000 : t + 0.3;
      };
      if (!spaced) {
        syl.forEach((x, i) => {
          const t = String(x.text).trim();
          if (t) words.push({ time: Number(x.time) / 1000, end: endOf(x, i), text: t, raw: String(x.text), line: lineNo });
        });
        return;
      }
      let cur = null;
      const flush = () => {
        if (cur) {
          cur.text = cur.raw.trim();
          if (cur.text) words.push(cur);
        }
        cur = null;
      };
      syl.forEach((x, i) => {
        const raw = String(x.text);
        if (!cur) cur = { time: Number(x.time) / 1000, end: endOf(x, i), raw: '', text: '', line: lineNo };
        cur.raw += raw;
        cur.end = Math.max(cur.end, endOf(x, i));
        if (/\s$/.test(raw) || i === syl.length - 1 || /^\s/.test(String(syl[i + 1].text))) flush();
      });
      return;
    }
    if (!text || !Number.isFinite(Number(line.time))) return;
    const start = Number(line.time) / 1000;
    const next = data.lyrics[idx + 1];
    const lineEnd = Number.isFinite(Number(line.duration)) && Number(line.duration) > 0
      ? start + Number(line.duration) / 1000
      : next && Number.isFinite(Number(next.time)) ? Number(next.time) / 1000 : start + 3;
    const dur = Math.min(Math.max(lineEnd - start - 0.15, 0.4), 6);
    const ws = splitWords(text);
    ws.forEach((w, k) => words.push({ time: start + (dur * k) / ws.length, end: start + (dur * (k + 1)) / ws.length, text: w, raw: w, line: lineNo }));
  });
  return {
    words,
    lineTexts,
    duration: parseTotalSeconds(data.metadata && data.metadata.totalDuration),
    source: (data.metadata && data.metadata.source) || '-',
    type,
  };
}
const normText = (x) => x.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
const wordSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;
function splitWords(t) {
  const parts = t.split(/\s+/).filter(Boolean);
  if (parts.length > 1 || !wordSegmenter) return parts;
  const segs = Array.from(wordSegmenter.segment(t)).filter((x) => x.isWordLike).map((x) => x.segment);
  return segs.length ? segs : parts;
}
function splitBySpace(items) {
  const groups = [];
  let cur = [];
  const flush = () => { if (cur.length) groups.push(cur); cur = []; };
  for (const w of items) {
    if (!w.raw.trim()) { flush(); continue; }
    if (/^\s/.test(w.raw)) flush();
    cur.push(w);
    if (/\s$/.test(w.raw)) flush();
  }
  flush();
  return groups;
}
function splitByText(items, texts) {
  if (!texts || !texts.length) return null;
  const solid = items.filter((w) => w.text);
  const key = normText(solid.map((w) => w.text).join(''));
  const target = texts.find((t) => normText(t) === key);
  if (!target) return null;
  const lens = splitWords(target).map((x) => normText(x).length).filter(Boolean);
  const groups = [];
  let i = 0;
  for (const n of lens) {
    const g = [];
    let got = 0;
    while (i < solid.length && got < n) {
      g.push(solid[i]);
      got += normText(solid[i].text).length;
      i++;
    }
    if (g.length) groups.push(g);
  }
  return i === solid.length ? groups : null;
}
function splitByGap(items) {
  const solid = items.filter((w) => w.text);
  if (solid.length < 2) return [solid];
  const gaps = solid.slice(1).map((w, i) => w.time - solid[i].time);
  const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] || 0.1;
  const groups = [];
  let cur = [solid[0]];
  for (let i = 1; i < solid.length; i++) {
    if (gaps[i - 1] > med * 1.8 || cur.length >= 8) { groups.push(cur); cur = []; }
    cur.push(solid[i]);
  }
  groups.push(cur);
  return groups;
}
async function normalizeWords(words, getTexts) {
  const byLine = new Map();
  for (const w of words) {
    if (!byLine.has(w.line)) byLine.set(w.line, []);
    byLine.get(w.line).push(w);
  }
  const out = [];
  let merged = 0;
  let texts = null;
  for (const items of byLine.values()) {
    items.sort((a, b) => a.time - b.time);
    const solid = items.filter((w) => w.text);
    const single = solid.filter((w) => [...w.text].length === 1).length;
    const charLevel = solid.length >= 4 && single / solid.length >= 0.7;
    if (!charLevel) { out.push(...solid); continue; }
    merged++;
    let groups;
    if (items.some((w) => /\s/.test(w.raw))) {
      groups = splitBySpace(items);
    } else {
      if (texts === null) texts = await getTexts();
      groups = splitByText(items, texts) || splitByGap(items);
    }
    for (const g of groups) {
      out.push({
        text: g.map((w) => w.text).join(''),
        time: g[0].time,
        end: g[g.length - 1].end,
        line: g[0].line,
      });
    }
  }
  return { words: out, merged };
}
async function getLyrics(title, artist, deadline) {
  const first = String(artist || '').split(',')[0].trim();
  const clean = String(title).replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').replace(/\s+-\s+.*$/, '').replace(/\s+/g, ' ').trim() || title;
  const seen = new Set();
  const attempts = [[title, artist || ''], [title, first], [clean, first]].filter(([t, a]) => {
    const key = `${t}|${a}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let lastErr = new Error('Lirik tidak ditemukan');
  for (const [t, a] of attempts) {
    if (deadline && deadline - Date.now() < 120000) break;
    try {
      const data = await queryLyricsHosts(t, a);
      if (!data) throw new Error('Lirik tidak ditemukan');
      const res = lyricsToWords(data);
      if (!res.words.length) throw new Error('Lirik tidak tersedia untuk lagu ini');
      const n = await normalizeWords(res.words, async () => res.lineTexts);
      if (!n.words.length) throw new Error('Lirik tidak tersedia untuk lagu ini');
      return { duration: res.duration, words: n.words, merged: n.merged, source: res.source, type: res.type };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}
const normDur = (d) => {
  const n = Number(d) || 0;
  return n > 10000 ? n / 1000 : n;
};
function probeDuration(file) {
  return new Promise((resolve) => {
    execFile(ffmpegPath, ['-hide_banner', '-i', file], (err, stdout, stderr) => {
      const m = String(stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) : 0);
    });
  });
}
function renderInWorker(job, onProgress, isAborted) {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, '..', 'Library', 'render-worker.js'), [], {
      execArgv: ['--expose-gc'],
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    let settled = false;
    let watch = null;
    let limit = null;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      clearTimeout(limit);
      if (err) reject(err); else resolve();
    };
    watch = setInterval(() => {
      if (!isAborted()) return;
      try { child.send({ type: 'abort' }); } catch (e) {}
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      finish(new HttpError('Dibatalkan oleh klien', 499));
    }, 300);
    limit = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new HttpError('Waktu render habis. Coba potongan yang lebih pendek.', 504));
    }, Math.max(5000, job.deadline - Date.now() - 20000));
    child.on('message', (m) => {
      if (m.type === 'progress') onProgress(m.p);
      else if (m.type === 'done') finish();
      else if (m.type === 'error') finish(new HttpError(m.message, m.statusCode || 500));
    });
    child.on('error', (e) => finish(e));
    child.on('exit', (code, signal) => {
      setTimeout(() => finish(new HttpError(
        signal
          ? `Proses render dihentikan (${signal}), kemungkinan memori habis. Turunkan renderMemoryMB atau maxConcurrent.`
          : `Proses render berhenti mendadak (kode ${code}). Lihat Console untuk detailnya.`,
        503,
      )), 300);
    });
    child.send({ type: 'job', job });
  });
}
async function generate(params, key, progress = () => {}, isAborted = () => false) {
  if (!key) throw new HttpError('API key wajib diisi. Dapatkan key di https://rizkyrohan.ai.id', 401);
  const { query, fromArg, toArg } = parseRequest(params);
  const t0 = Date.now();
  const deadline = t0 + BUDGET_MS;
  const check = () => { if (isAborted()) throw new HttpError('Dibatalkan oleh klien', 499); };
  const log = (m) => console.log('[lyricsdev]', ((Date.now() - t0) / 1000).toFixed(1) + 's', m);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyricsdev-'));
  try {
    progress('song', 'Mencari lagu', 4);
    const song = await findSong(query, key);
    log('lagu ditemukan: ' + song.title);
    progress('lyrics', 'Mengambil lirik per kata', 10);
    const tmpAudio = path.join(workDir, 'audio.tmp');
    const ac = new AbortController();
    const audioTimer = setTimeout(() => ac.abort(), 60000);
    const audioP = downloadAudio(song.download, tmpAudio, ac.signal)
      .then(async () => ({ file: tmpAudio, dur: await probeDuration(tmpAudio) }))
      .catch(() => null)
      .finally(() => clearTimeout(audioTimer));
    let lyr;
    try {
      lyr = await getLyrics(song.title, song.artist, deadline);
    } catch (e) {
      ac.abort();
      throw e;
    }
    check();
    log(`lirik selesai (${lyr.source}, ${lyr.type})`);
    progress('audio', 'Menyiapkan audio', 20);
    const audio = await audioP;
    check();
    log(audio ? 'audio siap' : 'audio gagal, tanpa suara');
    const audioFile = audio ? audio.file : null;
    const audioDur = audio ? audio.dur : 0;
    const lastLyric = lyr.words[lyr.words.length - 1].end;
    const total = audioDur || normDur(lyr.duration) || lastLyric + 10;
    const start = fromArg ? toSec(fromArg) : 0;
    let end = toArg ? toSec(toArg) : start + MAX_LEN;
    if (end - start > MAX_LEN) end = start + MAX_LEN;
    end = Math.min(end, total);
    if (end <= start) throw new HttpError('Rentang waktu tidak valid');
    const duration = end - start;
    const lyricLines = buildLyricLines(lyr.words, start, end);
    if (!lyricLines.length) throw new HttpError('Tidak ada lirik di rentang waktu itu', 404);
    const funcName = toFuncName(song.title);
    const artists = String(song.artist || '').split(',').map((x) => x.trim()).filter(Boolean);
    const first = artists[0] || 'unknown';
    const meta = {
      funcName,
      file: `${funcName}.ts`,
      artistCamel: toFuncName(first),
      artistSlug: first.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'unknown',
      windowTitle: Array.from(`${funcName}.ts \u2014 ${(artists.join(', ') || 'Unknown').toUpperCase()}`).slice(0, 80).join(''),
    };
    if (deadline - Date.now() < 70000) {
      throw new HttpError('Server terlalu lambat saat mengambil data lagu. Coba lagi sebentar.', 504);
    }
    const out = path.join(workDir, 'lyrics.mp4');
    progress('render', 'Merender video', 24);
    await renderInWorker(
      { words: lyr.words, start, end, duration, funcName, artists, meta, audioFile, out, deadline },
      (p) => progress('render', 'Merender video', 24 + Math.round(p * 62)),
      isAborted,
    );
    log('render selesai');
    progress('upload', 'Mengupload video', 90);
    const uploaded = await uploadFile(out, { timeout: Math.max(15000, Math.min(90000, deadline - Date.now() - 3000)) });
    log('upload selesai');
    const videoUrl = extractUrl(uploaded);
    if (!videoUrl) throw new Error('Upload selesai tetapi URL video tidak ditemukan');
    return {
      videoUrl,
      titleSong: song.title,
      artistsSong: song.artist,
      duration: `${fmtTime(start)} - ${fmtTime(end)}`,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ status: false, creator: CREATOR, message: 'Method tidak didukung' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const params = { ...req.query, ...body };
  if (params.config) {
    return res.status(200).json({
      status: true,
      creator: CREATOR,
      result: { maxSeconds: Math.floor(MAX_LEN), maxFrames: setting.maxFrames, fps: setting.fps },
    });
  }
  if (params.ping) {
    return res.status(200).json({
      status: true,
      creator: CREATOR,
      result: { ready: true, node: process.version, ffmpeg: hasFfmpeg(), ffmpegPath, font: fs.existsSync(FONT_FILE), antrean: queue.stats(), memoryMB: Math.round(process.memoryUsage().rss / 1048576), uptimeDetik: Math.round(process.uptime()), pm2: process.env.pm_id !== undefined },
    });
  }
  const stream = String(params.stream || '') === '1';
  let beat = null;
  let release = null;
  let aborted = false;
  let finished = false;
  const ctl = {};
  res.on('close', () => {
    if (!finished) {
      aborted = true;
      if (ctl.cancel) ctl.cancel();
    }
  });
  const send = (o) => { try { res.write(JSON.stringify(o) + '\n'); } catch (e) {} };
  if (stream) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('X-Accel-Buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();
    send({ event: 'progress', step: 'start', message: 'Memulai', pct: 1 });
    beat = setInterval(() => send({ event: 'ping' }), 8000);
  }
  try {
    const cookies = parseCookies(req.headers.cookie);
    const key = String(req.headers['x-api-key'] || params.key || params.apikey || cookies[COOKIE_KEY] || '').trim();
    release = await queue.acquire((pos) => {
      if (stream) send({ event: 'progress', step: 'queue', message: `Menunggu antrean, ${pos} di depan`, pct: 0 });
    }, ctl);
    const result = await generate(params, key, (step, message, pct) => {
      if (stream) send({ event: 'progress', step, message, pct });
    }, () => aborted);
    finished = true;
    if (stream) {
      send({ status: true, creator: CREATOR, result });
      return res.end();
    }
    return res.status(200).json({ status: true, creator: CREATOR, result });
  } catch (e) {
    let code = e.statusCode || 500;
    if (!e.statusCode && /tidak ditemukan|tidak tersedia/i.test(e.message)) code = 404;
    if (code >= 500) console.error('[lyricsdev] gagal:', e && e.stack ? e.stack : e);
    else console.log('[lyricsdev] ditolak', code + ':', e.message);
    finished = true;
    if (stream) {
      send({ status: false, creator: CREATOR, code, message: e.message });
      return res.end();
    }
    return res.status(code).json({ status: false, creator: CREATOR, message: e.message });
  } finally {
    if (beat) clearInterval(beat);
    if (release) release();
  }
};
module.exports.busy = () => { const q = queue.stats(); return q.running + q.waiting > 0; };
module.exports.internals = { lyricsToWords, getLyrics, buildLyricLines, buildLines, buildDiagnostics, renderVideo, toFuncName };
