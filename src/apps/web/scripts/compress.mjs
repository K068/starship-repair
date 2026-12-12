// Do the expensive compression once, before shipping. Do not recompress WOFF2 or Ogg.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { brotliCompress, gzip, constants } from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const files = await readdir(root, { recursive: true });
const compress = promisify(brotliCompress);
const deflate = promisify(gzip);
await Promise.all(
  files
    .filter((f) => /\.(js|css|wav|html|svg|json)$/.test(f))
    .map(async (name) => {
      const path = join(root, name);
      const bytes = await readFile(path);
      const [br, gz] = await Promise.all([
        compress(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
        deflate(bytes, { level: 9 }),
      ]);
      if (br.length < bytes.length) await writeFile(path + '.br', br);
      if (gz.length < bytes.length) await writeFile(path + '.gz', gz);
    }),
);
