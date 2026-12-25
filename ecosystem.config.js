const setting = require('./setting');
module.exports = {
  apps: [
    {
      name: 'lyricsdev',
      script: 'server.js',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_memory_restart: `${setting.maxMemoryMB}M`,
      min_uptime: '10s',
      max_restarts: 20,
      exp_backoff_restart_delay: 200,
      kill_timeout: 5000,
      time: true,
    },
  ],
};
