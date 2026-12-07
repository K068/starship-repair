const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'starship-repair-server',
      cwd: path.resolve(__dirname, '../src/apps/server'),
      script: 'dist/index.js',
      // 房间与对局状态纯内存存储在进程 Map 中，必须保持单实例运行
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
      },
    },
  ],
};
