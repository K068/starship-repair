import { fileURLToPath } from 'node:url';
import { renameSync, writeFileSync, copyFileSync, cpSync } from 'node:fs';
import { mergeConfig } from 'vite';
import config from './vite.config.ts';

const local = path => fileURLToPath(new URL(path, import.meta.url));
export default mergeConfig(config, {
  base: './',
  define: { 'import.meta.env.VITE_SOLO': JSON.stringify('1') },
  resolve: { alias: { './net.ts': local('./src/localGame.ts'), 'node:util': local('./src/rosterEqual.ts') } },
  plugins: [{
    name: 'pages-entry',
    writeBundle({ dir }) {
      renameSync(dir + '/trial.html', dir + '/index.html');
      writeFileSync(dir + '/.nojekyll', '');
      copyFileSync(local('../../../LICENSE'), dir + '/LICENSE');
      copyFileSync(local('./public/LICENSE-SmileySans.txt'), dir + '/LICENSE-SmileySans.txt');
      cpSync(local('./public/sfx'), dir + '/sfx', { recursive: true });
    },
  }],
  build: { copyPublicDir: false, outDir: '../../dist/trial', emptyOutDir: true, rollupOptions: { input: 'trial.html' } },
});
