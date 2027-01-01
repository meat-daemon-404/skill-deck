import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { createSkillDeckServer } from '../src/index.js';

function reqJson(port: number, method: string, urlPath: string, body?: unknown) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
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
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('@skilldeck/server v0.4.0 schema validation & audit report endpoints', () => {
  it('serves /api/hub/validate-schemas and /api/immune/audit-report (markdown, html, json)', async () => {
    const server = createSkillDeckServer({ defaultMode: 'demo' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      const schemaGet = await reqJson(port, 'GET', '/api/hub/validate-schemas');
      expect(schemaGet.status).toBe(200);
      const schemaParsed = JSON.parse(schemaGet.body);
      expect(schemaParsed.checkedTools).toBe(7);
      expect(schemaParsed.valid).toBe(true);

      const schemaPost = await reqJson(port, 'POST', '/api/hub/validate-schemas', {
        tools: [
          {
            name: 'skilldeck_search_tools',
            description: 'Duplicate name colliding with built-in meta-tool.',
            inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
          },
        ],
      });
      expect(schemaPost.status).toBe(200);
      const dup = JSON.parse(schemaPost.body);
      expect(dup.valid).toBe(false);
      expect(dup.errorCount).toBeGreaterThanOrEqual(1);

      const auditMd = await reqJson(port, 'GET', '/api/immune/audit-report?mode=demo&format=markdown');
      expect(auditMd.status).toBe(200);
      expect(auditMd.body).toContain('# SkillDeck Security Audit Report');

      const auditHtml = await reqJson(port, 'GET', '/api/immune/audit-report?mode=demo&format=html');
      expect(auditHtml.status).toBe(200);
      expect(auditHtml.headers['content-security-policy']).toContain("default-src 'none'");
      expect(auditHtml.body).not.toMatch(/https?:\/\//i);

      const auditJson = await reqJson(port, 'GET', '/api/immune/audit-report?mode=demo&format=json');
      expect(auditJson.status).toBe(200);
      const snap = JSON.parse(auditJson.body);
      expect(snap.schema.checkedTools).toBe(7);

      const badFmt = await reqJson(port, 'GET', '/api/immune/audit-report?format=xml');
      expect(badFmt.status).toBe(400);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
