const COOKIE_KEY = 'lyricsdev_key';
function parseCookies(header) {
  const out = Object.create(null);
  String(header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const name = part.slice(0, i).trim();
    let value = part.slice(i + 1).trim();
    try { value = decodeURIComponent(value); } catch (e) {}
    if (name && !(name in out)) out[name] = value;
  });
  return out;
}
function serializeCookie(name, value, opts = {}) {
  let s = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict`;
  if (opts.secure) s += '; Secure';
  if (opts.maxAge !== undefined) s += `; Max-Age=${Math.floor(opts.maxAge)}`;
  return s;
}
function isHttps(req) {
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}
module.exports = { COOKIE_KEY, parseCookies, serializeCookie, isHttps };
