const { COOKIE_KEY, parseCookies, serializeCookie, isHttps } = require('../Library/Cookie');
const CREATOR = 'rizkyrohan';
const REMEMBER_SECONDS = 30 * 24 * 60 * 60;
const mask = (k) => (k.length > 8 ? `${k.slice(0, 4)}****${k.slice(-4)}` : `${k.slice(0, 2)}****`);
const reply = (res, code, body) => res.status(code).json({ status: code < 400, creator: CREATOR, ...body });
module.exports = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const secure = isHttps(req);
  if (req.method === 'GET') {
    const key = parseCookies(req.headers.cookie)[COOKIE_KEY];
    return reply(res, 200, { result: { loggedIn: !!key, keyHint: key ? mask(key) : null } });
  }
  if (req.method === 'POST') {
    if (!/application\/json/i.test(String(req.headers['content-type'] || ''))) {
      return reply(res, 415, { message: 'Content-Type harus application/json' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const key = String(body.key || '').trim();
    if (!key) return reply(res, 400, { message: 'API key wajib diisi' });
    if (key.length > 256) return reply(res, 400, { message: 'API key terlalu panjang' });
    const remember = body.remember === true || body.remember === 'true';
    res.setHeader('Set-Cookie', serializeCookie(COOKIE_KEY, key, {
      secure,
      maxAge: remember ? REMEMBER_SECONDS : undefined,
    }));
    return reply(res, 200, { result: { loggedIn: true, keyHint: mask(key), remember } });
  }
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', serializeCookie(COOKIE_KEY, '', { secure, maxAge: 0 }));
    return reply(res, 200, { result: { loggedIn: false, keyHint: null } });
  }
  res.setHeader('Allow', 'GET, POST, DELETE');
  return reply(res, 405, { message: 'Method tidak didukung' });
};
