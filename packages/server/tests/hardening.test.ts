import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSkillDeckServer } from '../src/index.js';

function rawHttp(port: number, method: string, rawPath: string, body?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: rawPath,
        headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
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
    if (body) req.write(body);
    req.end();
  });
}

describe('@skilldeck/server hardening HTTP status & path guards', () => {
  it('returns 400 on malformed percent-encoding, null bytes, invalid JSON, and invalid quarantine decision; 404 on unknown quarantine ID', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-srv-'));
    const webDist = path.join(tmpBase, 'dist');
    const siblingDist = path.join(tmpBase, 'dist-secret');
    fs.mkdirSync(webDist, { recursive: true });
    fs.mkdirSync(siblingDist, { recursive: true });
    fs.writeFileSync(path.join(webDist, 'index.html'), '<h1>ok</h1>', 'utf8');
    fs.writeFileSync(path.join(siblingDist, 'secret.txt'), 'TOP_SECRET', 'utf8');

    const server = createSkillDeckServer({ webDistPath: webDist });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      // Malformed percent encoding -> 400
      const badPct = await rawHttp(port, 'GET', '/%E0%A4%A');
      expect(badPct.status).toBe(400);

      // Null byte -> 400
      const nullByte = await rawHttp(port, 'GET', '/index.html%00.txt');
      expect(nullByte.status).toBe(400);

      // Sibling prefix collision traversal -> 403
      const sibling = await rawHttp(port, 'GET', '/..%2fdist-secret/secret.txt');
      expect(sibling.status).toBe(403);
      expect(sibling.body).not.toContain('TOP_SECRET');

      // Invalid JSON -> 400 (previously 500)
      const badJson = await rawHttp(port, 'POST', '/api/route', '{not-json');
      expect(badJson.status).toBe(400);

      // Invalid quarantine decision -> 400
      const badDec = await rawHttp(
        port,
        'POST',
        '/api/hub/quarantine/resolve',
        JSON.stringify({ id: 'q1', decision: 'nuke' }),
      );
      expect(badDec.status).toBe(400);

      // Unknown quarantine ID -> 404 (previously 500)
      const missingQ = await rawHttp(
        port,
        'POST',
        '/api/hub/quarantine/resolve',
        JSON.stringify({ id: 'does-not-exist', decision: 'reject' }),
      );
      expect(missingQ.status).toBe(404);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});
