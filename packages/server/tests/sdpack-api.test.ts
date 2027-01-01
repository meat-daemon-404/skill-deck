import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { createSkillDeckServer } from '../src/index.js';

function reqJson(port: number, method: string, urlPath: string, body?: unknown) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: urlPath,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c.toString('utf8');
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('@skilldeck/server v0.5.0 sdpack & policy diff endpoints', () => {
  it('exports & verifies .sdpack bundles and detects tampering', async () => {
    const server = createSkillDeckServer({ defaultMode: 'demo' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      const packedRes = await reqJson(port, 'POST', '/api/export/sdpack', { mode: 'demo', target: 'claude-code' });
      expect(packedRes.status).toBe(200);
      const bundle = JSON.parse(packedRes.body) as {
        schema: string;
        files: Array<{ content: string }>;
      };
      expect(bundle.schema).toBe('skilldeck.sdpack.v1');

      const verifyOk = await reqJson(port, 'POST', '/api/export/verify-sdpack', { bundle, strict: true });
      expect(verifyOk.status).toBe(200);
      expect(JSON.parse(verifyOk.body).valid).toBe(true);

      bundle.files[0]!.content += 'TAMPERED';
      const verifyBad = await reqJson(port, 'POST', '/api/export/verify-sdpack', { bundle });
      expect(verifyBad.status).toBe(400);
      expect(JSON.parse(verifyBad.body).valid).toBe(false);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('diffs two workspace snapshots via POST /api/policy/diff', async () => {
    const server = createSkillDeckServer({ defaultMode: 'demo' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      const repRes = await reqJson(port, 'GET', '/api/report?mode=demo');
      const report = JSON.parse(repRes.body) as { summary: { immunityScore: number } };

      const okRes = await reqJson(port, 'POST', '/api/policy/diff', { baseline: report, candidate: report });
      expect(okRes.status).toBe(200);
      expect(JSON.parse(okRes.body).gatePassed).toBe(true);

      const badRes = await reqJson(port, 'POST', '/api/policy/diff', {
        baseline: report,
        candidate: { ...report, summary: { ...report.summary, immunityScore: 0 } },
      });
      expect(badRes.status).toBe(200);
      expect(JSON.parse(badRes.body).gatePassed).toBe(false);

      const missing = await reqJson(port, 'POST', '/api/policy/diff', { baseline: report });
      expect(missing.status).toBe(400);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
