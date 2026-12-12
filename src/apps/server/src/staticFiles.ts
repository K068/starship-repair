import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
};
type Asset = {
  body: Buffer;
  gzip?: Buffer;
  br?: Buffer;
  etag: string;
  type: string;
  immutable: boolean;
};

function encoding(header: string, asset: Asset) {
  if (!header || (!asset.br && !asset.gzip)) return;
  const weights = new Map<string, number>();
  for (const token of header.toLowerCase().split(',')) {
    const [name, quality] = token.trim().split(/\s*;\s*q=/);
    weights.set(name, quality === undefined ? 1 : Number(quality));
  }
  const value = (name: string) => weights.get(name) ?? weights.get('*') ?? 0;
  const br = asset.br ? value('br') : 0;
  const gz = asset.gzip ? value('gzip') : 0;
  if (br > 0 && br >= gz) return 'br';
  if (gz > 0) return 'gzip';
}

// A production build is smaller than 2 MiB including both encodings. Read it once per process.
// Replacing dist requires a restart so HTML, JS, worklets and their encodings always agree.
export async function serveGame(app: FastifyInstance, root: string) {
  if (!existsSync(path.join(root, 'index.html'))) return;
  const files = new Set(await readdir(root, { recursive: true }));
  const assets = new Map<string, Asset>();
  await Promise.all(
    [...files].map(async (name) => {
      const type = types[path.extname(name)];
      if (!type) return;
      const key = '/' + name.split(path.sep).join('/');
      const read = (file: string) => readFile(path.join(root, file));
      const [body, br, gzip] = await Promise.all([
        read(name),
        files.has(name + '.br') ? read(name + '.br') : undefined,
        files.has(name + '.gz') ? read(name + '.gz') : undefined,
      ]);
      const digest = createHash('sha256').update(body).digest('base64url');
      assets.set(key, {
        body,
        br,
        gzip,
        type,
        etag: `W/"${digest}"`,
        immutable: /^\/assets\/.+-[\w-]{8,}\.[a-z0-9]+$/.test(key),
      });
    }),
  );
  app.setNotFoundHandler(async (request, reply) => {
    const url = request.url.split('?')[0];
    const asset = assets.get(url) ?? (path.extname(url) === '' ? assets.get('/index.html') : undefined);
    if (
      !asset ||
      url.startsWith('/socket.io') ||
      (request.method !== 'GET' && request.method !== 'HEAD')
    )
      return reply.code(404).send({ error: 'Not Found' });
    reply
      .header('cache-control', asset.immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
      .header('etag', asset.etag);
    if (asset.br || asset.gzip) {
      const vary = reply.getHeader('vary');
      reply.header('vary', vary ? vary + ', Accept-Encoding' : 'Accept-Encoding');
    }
    const tags = request.headers['if-none-match']?.split(/\s*,\s*/);
    if (tags?.some((tag) => tag === '*' || tag === asset.etag || 'W/' + tag === asset.etag))
      return reply.code(304).send();
    const format = encoding(request.headers['accept-encoding'] ?? '', asset);
    if (format) reply.header('content-encoding', format);
    return reply.type(asset.type).send(format ? asset[format] : asset.body);
  });
}
