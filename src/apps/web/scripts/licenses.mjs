// Include the actual browser dependencies selected by Rollup, including lazy chunks.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export default function licenseNotices() {
  return {
    name: 'starship-license-notices',
    apply: 'build',
    generateBundle(_options, bundle) {
      const notices = new Map();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const id of Object.keys(chunk.modules)) {
          const pos = id.lastIndexOf('/node_modules/');
          if (pos < 0 || id[0] === '\0') continue;
          const prefix = id.slice(0, pos + '/node_modules/'.length);
          const rest = id.slice(prefix.length);
          const dir =
            prefix +
            rest
              .split('/')
              .slice(0, rest.startsWith('@') ? 2 : 1)
              .join('/');
          if (notices.has(dir)) continue;
          const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
          const file = readdirSync(dir).find((f) => /^licen[cs]e(\.|$)/i.test(f));
          if (!file) this.error('Cannot find license for ' + name);
          const text = readFileSync(join(dir, file), 'utf8').trim();
          notices.set(dir, name + '@' + version + ' (' + license + ')\n\n' + text);
        }
      }
      const source = [...notices.values()].sort().join('\n\n-----\n\n') + '\n';
      this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY.txt', source });
    },
  };
}
