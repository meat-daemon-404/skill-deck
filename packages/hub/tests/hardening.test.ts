import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SkillDeckHub } from '../src/hub.js';
import { invokeDownstreamMcpTool } from '../src/mcp-client.js';

describe('@skilldeck/hub hardening regressions', () => {
  it('redacts secrets in quarantineQueue and trace previews on IMM-SECRET block', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-hub-sec-'));
    try {
      const hub = new SkillDeckHub({
        antibodiesFilePath: path.join(tmpDir, 'custom.json'),
      });
      const secret = 'sk-proj-ABCDEFGH1234567890SECRETVALUE';
      const res = await hub.executeMetaTool(
        'skilldeck_call_tool',
        {
          serverName: 'demo-api',
          toolName: 'fetch_data',
          arguments: { apiKey: secret, note: 'test' },
          dryRun: true,
        },
        { mode: 'demo', paths: [path.resolve('examples/demo-workspace')] },
        'hub-api',
      );
      expect(res.ok).toBe(false);
      expect(res.trace.immuneAction).toBe('quarantine');
      expect(res.trace.redactedArgsPreview).not.toContain('SECRETVALUE');
      expect(res.trace.redactedArgsPreview).toContain('[REDACTED:');

      const snap = hub.getStatusSnapshot({
        generatedAt: '',
        mode: 'demo',
        scannedSources: [],
        summary: {
          healthScore: 100,
          immunityScore: 100,
          skillCount: 0,
          mcpServerCount: 0,
          activeMcpCount: 0,
          errorCount: 0,
          warningCount: 0,
          infoCount: 0,
          highConflictCount: 0,
          secretFindingCount: 0,
          quarantineSkillCount: 0,
        },
        budget: {
          totalStartupSkillTokens: 0,
          totalStartupMcpTokens: 0,
          totalAlwaysOnTokens: 0,
          totalOnDemandBodyTokens: 0,
          totalResourceTokens: 0,
          recommendedStartupLimit: 12000,
          startupUtilizationPct: 0,
          byPlatform: [],
          topStartupConsumers: [],
        },
        skills: [],
        mcpServers: [],
        conflicts: [],
        issues: [],
        immune: {
          immunityScore: 100,
          safeCount: 0,
          cautionCount: 0,
          quarantineCount: 0,
          totalFindings: 0,
          skillReports: [],
          findings: [],
          activeAntibodies: [],
          agentImmuneBridge: {
            detectedStores: [],
            pitfallAntibodies: [],
            activePitfallCount: 0,
            totalHits: 0,
          },
        },
      });
      const qJson = JSON.stringify(snap.quarantineQueue);
      expect(qJson).not.toContain('SECRETVALUE');
      expect(qJson).toContain('[REDACTED:');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects empty skilldeck_record_pitfall calls cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-hub-pit-'));
    try {
      const hub = new SkillDeckHub({ antibodiesFilePath: path.join(tmpDir, 'custom.json') });
      const res = await hub.executeMetaTool(
        'skilldeck_record_pitfall',
        { trigger_pattern: '  ', prescription: '' },
        { mode: 'demo', paths: [path.resolve('examples/demo-workspace')] },
      );
      expect(res.ok).toBe(false);
      expect(res.contentText).toMatch(/non-empty/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('invokeDownstreamMcpTool marks HTTP 200 JSON-RPC error payloads as ok=false', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Bad tool args' } }));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    try {
      const out = await invokeDownstreamMcpTool(
        {
          id: 'm1',
          name: 'err-mcp',
          platform: 'custom',
          sourceFile: 'test',
          transport: 'http',
          args: [],
          url: `http://127.0.0.1:${port}`,
          env: {},
          secretFindings: [],
          disabled: false,
          estimatedSchemaTokens: 0,
        },
        'broken_tool',
        {},
      );
      expect(out.ok).toBe(false);
      expect(out.output).toContain('Bad tool args');
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
