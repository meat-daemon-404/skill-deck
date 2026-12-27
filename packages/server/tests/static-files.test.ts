import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSkillDeckServer } from '../src/index.js';

describe('dashboard static files', () => {
  const entry = '<!doctype html><title>SkillDeck</title>';
  const script = 'export const ready = true;';
  const style = 'body { color: blue; }';
  let tmp: string;
  let built: string;
  let apiOnly: string;
  const servers: http.Server[] = [];

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-dashboard-'));
    const dist = path.join(tmp, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), entry);
    fs.writeFileSync(path.join(dist, 'assets', 'current.js'), script);
    fs.writeFileSync(path.join(dist, 'assets', 'current.css'), style);
    async function serve(webDistPath: string) {
      const { server, url } = await startSkillDeckServer({ port: 0, webDistPath });
      servers.push(server);
      return url;
    }
    built = await serve(dist);
    apiOnly = await serve(path.join(tmp, 'no-build'));
  });

  afterAll(async () => {
    await Promise.all(servers.map(server => new Promise<void>(done => server.close(() => done()))));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it.each(['/assets/old.js', '/assets/old.css?v=3', '/assets/old', '/favicon.ico'])(
    'returns a real 404 for a missing resource %s, with or without the build',
    async resource => {
      for (const url of [built, apiOnly]) {
        const res = await fetch(url + resource);
        expect(res.status).toBe(404);
        expect(res.headers.get('content-type')).not.toContain('text/html');
        expect(await res.text()).not.toBe(entry);
      }
    },
  );

  it.each(['/', '/overview/nested', '/workspace/release.v2'])(
    'retains client navigation for %s',
    async route => {
      const res = await fetch(built + route);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(await res.text()).toBe(entry);
    },
  );

  it.each([
    ['/assets/current.js?rev=live', 'text/javascript', script],
    ['/assets/current.css', 'text/css', style],
  ])('serves actual %s bytes with their original content type', async (asset, mime, body) => {
    const res = await fetch(built + asset);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain(mime);
    expect(await res.text()).toBe(body);
  });

  it('keeps the API-only landing message and API responses distinct', async () => {
    const landing = await fetch(apiOnly + '/');
    expect(landing.status).toBe(200);
    expect(landing.headers.get('content-type')).toContain('text/plain');
    expect(await landing.text()).toContain('Build apps/web');
    for (const url of [apiOnly, built]) {
      const health = await fetch(url + '/api/health');
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ ok: true });
      const unknown = await fetch(url + '/api/not-a-route');
      expect(unknown.status).toBe(404);
      expect(unknown.headers.get('content-type')).toContain('application/json');
    }
  });
});
