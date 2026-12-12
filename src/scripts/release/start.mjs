import { fileURLToPath } from 'node:url';

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('请使用 Node.js 22 或更新版本启动本游戏。推荐 Node.js 24 LTS。');
  process.exit(1);
}

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
process.env.NODE_ENV ??= 'production';
await import('./src/apps/server/dist/index.js');
console.log('\n  错位视野 · 星际破船抢修队  /  Starship Repair');
console.log('  本机打开 http://localhost:' + (process.env.PORT || 3001));
console.log('  队友可在同一局域网内扫码加入。按 Ctrl+C 停止游戏服务。\n');
