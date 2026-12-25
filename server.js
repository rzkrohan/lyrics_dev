const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const setting = require('./setting');
const lyricsdev = require('./api/lyricsdev');
const session = require('./api/session');
const CREATOR = 'rizkyrohan';
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};
function decorate(res) {
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(obj));
    return res;
  };
}
function readBody(req, limit = 100 * 1024) {
  return new Promise((resolve) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return resolve(undefined);
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { req.destroy(); resolve({}); } else chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      if (/application\/json/i.test(req.headers['content-type'] || '')) {
        try { return resolve(JSON.parse(raw)); } catch (e) { return resolve({}); }
      }
      resolve(Object.fromEntries(new URLSearchParams(raw)));
    });
    req.on('error', () => resolve({}));
  });
}
async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (e) { return false; }
  const file = path.normalize(path.join(PUBLIC, rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return false;
  let st;
  try { st = await fs.promises.stat(file); } catch (e) { return false; }
  if (!st.isFile()) return false;
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}
const server = http.createServer(async (req, res) => {
  decorate(res);
  try {
    const url = new URL(req.url, 'http://localhost');
    req.query = Object.fromEntries(url.searchParams);
    req.body = await readBody(req);
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (p.startsWith('/api/')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (p === '/api/lyricsdev') return await lyricsdev(req, res);
    if (p === '/api/session') return await session(req, res);
    if (p.startsWith('/api/')) return res.status(404).json({ status: false, creator: CREATOR, message: 'Endpoint tidak ditemukan' });
    if (await serveStatic(req, res, p === '/' ? '/index.html' : p)) return;
    return res.status(404).json({ status: false, creator: CREATOR, message: 'Tidak ditemukan' });
  } catch (e) {
    console.error('[server] error:', e && e.stack ? e.stack : e);
    if (!res.headersSent) return res.status(500).json({ status: false, creator: CREATOR, message: 'Terjadi kesalahan di server' });
    res.end();
  }
});
server.requestTimeout = 0;
server.headersTimeout = 65000;
server.keepAliveTimeout = 65000;
function cleanTmp() {
  try {
    const dir = os.tmpdir();
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith('lyricsdev-')) continue;
      const full = path.join(dir, name);
      try {
        if (Date.now() - fs.statSync(full).mtimeMs > 10 * 60 * 1000) fs.rmSync(full, { recursive: true, force: true });
      } catch (e) {}
    }
  } catch (e) {}
}
const port = setting.port || Number(process.env.SERVER_PORT) || Number(process.env.PORT) || 3000;
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `[server] Port ${port} sudah dipakai.` : '[server] gagal start: ' + e.message);
  process.exit(1);
});
server.listen(port, setting.host, () => {
  cleanTmp();
  console.log(`[server] Lyricsdev berjalan di http://${setting.host}:${port}`);
  console.log(`[server] Cek dependency: http://localhost:${port}/api/lyricsdev?ping=1`);
});
if (process.env.pm_id !== undefined) {
  const soft = setting.maxMemoryMB * 0.8;
  setInterval(() => {
    const mb = process.memoryUsage().rss / 1048576;
    if (mb > soft && !lyricsdev.busy()) {
      console.log(`[server] memori ${Math.round(mb)} MB melewati ${Math.round(soft)} MB saat idle, restart lewat pm2`);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    }
  }, setting.memoryCheckMs).unref();
}
process.on('unhandledRejection', (e) => console.error('[server] unhandledRejection:', e));
process.on('uncaughtException', (e) => console.error('[server] uncaughtException:', e));
['SIGTERM', 'SIGINT'].forEach((sig) => process.on(sig, () => {
  console.log(`[server] ${sig}, menutup server`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}));
