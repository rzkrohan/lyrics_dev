const { spawn } = require('child_process');
const path = require('path');
let bin = null;
try {
  bin = require.resolve('pm2/bin/pm2-runtime');
} catch (e) {
  console.warn('[start] pm2 belum terpasang (jalankan: npm install). Server dijalankan tanpa pm2.');
}
if (!bin) {
  require('./server.js');
} else {
  const child = spawn(process.execPath, [bin, 'start', path.join(__dirname, 'ecosystem.config.js')], {
    stdio: 'inherit',
    cwd: __dirname,
  });
  ['SIGINT', 'SIGTERM'].forEach((sig) => process.on(sig, () => child.kill(sig)));
  child.on('exit', (code) => process.exit(code == null ? 0 : code));
}
