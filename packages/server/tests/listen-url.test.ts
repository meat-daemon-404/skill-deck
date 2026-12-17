import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { startSkillDeckServer } from '../src/index.js';

describe('local server URL', () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  });

  for (const [host, urlHost] of [
    ['::1', '[::1]'],
    ['127.0.0.1', '127.0.0.1'],
    ['localhost', 'localhost'],
  ]) it(`returns a usable HTTP URL for ${host}`, async (t) => {
    const started = await startSkillDeckServer({ host, port: 0 }).catch((error: NodeJS.ErrnoException) => {
      if (host === '::1' && (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL')) {
        t.skip('IPv6 loopback is unavailable on this runner');
        return undefined;
      }
      throw error;
    });
    if (!started) return;
    server = started.server;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    expect(started.host).toBe(host);
    expect(started.port).toBe(address.port);
    expect(started.port).toBeGreaterThan(0);
    expect(started.url).toBe(`http://${urlHost}:${address.port}`);
    // Force a direct loopback connection even if the runner sets an HTTP proxy.
    const agent = new http.Agent({ keepAlive: false });
    try {
      const response = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        const req = http.get(new URL('/api/health', started.url), { agent }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { body += chunk; });
          res.on('error', reject);
          res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        req.setTimeout(3000, () => req.destroy(new Error('Loopback health request timed out')));
        req.on('error', reject);
      });
      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toMatchObject({ ok: true });
    } finally {
      agent.destroy();
    }
  });
});
