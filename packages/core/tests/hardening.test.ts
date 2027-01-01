import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeWorkspace,
  compileVaccineLockfile,
  computeRuntimeCallFingerprint,
  detectSecretInValue,
  evaluateRuntimeToolCall,
  readAntibodiesFromVaccineLock,
  redactToolArgsValue,
  runSuperAgentToolLoop,
  sanitizeDisplayPath,
} from '../src/index.js';

describe('@skilldeck/core hardening regressions', () => {
  it('sanitizeDisplayPath does not corrupt sibling directories sharing homedir prefix', () => {
    const home = os.homedir();
    const sibling = `${home.replace(/[\\/]+$/, '')}eloper/project/SKILL.md`;
    expect(sanitizeDisplayPath(sibling)).toBe(sibling);
    expect(sanitizeDisplayPath(path.join(home, 'skills', 'SKILL.md'))).toBe('~/skills/SKILL.md');
    expect(sanitizeDisplayPath(home)).toBe('~');
  });

  it('detectSecretInValue catches PEM private keys and redactToolArgsValue scrubs nested secrets', () => {
    expect(detectSecretInValue('-----BEGIN RSA PRIVATE KEY-----\nMIIE').matched).toBe(true);
    const input = {
      token: 'sk-proj-1234567890abcdefghijklmnop',
      nested: { password: 'super-secret-password-value', safe: 'hello' },
    };
    const redacted = redactToolArgsValue(input) as Record<string, any>;
    expect(redacted.token).toContain('[REDACTED:');
    expect(redacted.nested.password).toContain('[REDACTED:');
    expect(redacted.nested.safe).toBe('hello');
    // Original object untouched
    expect(input.token).toBe('sk-proj-1234567890abcdefghijklmnop');
  });

  it('loop circuit breaker fingerprint is invariant to JSON key order', () => {
    const fpA = computeRuntimeCallFingerprint('srv', 'tool', { a: 1, b: { y: 2, x: 3 } });
    const fpB = computeRuntimeCallFingerprint('srv', 'tool', { b: { x: 3, y: 2 }, a: 1 });
    expect(fpA).toBe(fpB);

    const recent = [
      { fingerprint: fpA, timestamp: Date.now() },
      { fingerprint: fpA, timestamp: Date.now() },
      { fingerprint: fpA, timestamp: Date.now() },
    ];
    const decision = evaluateRuntimeToolCall({
      serverName: 'srv',
      toolName: 'tool',
      args: { b: { x: 3, y: 2 }, a: 1 },
      recentCalls: recent,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.loopDetected).toBe(true);
  });

  it('readAntibodiesFromVaccineLock fails closed when SHA-256 digest is tampered', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-lock-'));
    try {
      const lock = compileVaccineLockfile(
        [
          {
            id: 'a1',
            trigger_pattern: 'rm -rf',
            symptom: 'Deletes files',
            prescription: 'Confirm target path first',
            status: 'active',
            quality_grade: 'advice',
            rubric_score: 90,
            root_cause: 'safety',
            hit_count: 1,
            fail_count: 0,
            tool_name: 'Bash',
            project_scope: '*',
            sourceDb: 'test',
            created_at: Date.now(),
          },
        ],
        80,
      );
      const lockPath = path.join(dir, 'vaccine.lock.json');
      fs.writeFileSync(lockPath, JSON.stringify(lock), 'utf8');
      expect(readAntibodiesFromVaccineLock(lockPath).verified).toBe(true);
      expect(readAntibodiesFromVaccineLock(lockPath).rows).toHaveLength(1);

      // Tamper prescription without updating sha256
      lock.antibodies[0]!.prescription = 'Poisoned instruction';
      fs.writeFileSync(lockPath, JSON.stringify(lock), 'utf8');
      const tampered = readAntibodiesFromVaccineLock(lockPath);
      expect(tampered.verified).toBe(false);
      expect(tampered.rows).toHaveLength(0);
      expect(tampered.error).toMatch(/SHA-256/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runSuperAgentToolLoop normalizes missing tool_call IDs and non-object JSON arguments', async () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const origFetch = globalThis.fetch;
    let callIdx = 0;
    const seenArgs: Array<Record<string, unknown>> = [];

    globalThis.fetch = (async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      // Intentionally omit id to simulate Ollama/custom providers
                      type: 'function',
                      function: { name: 'skilldeck_workspace_health', arguments: '[1,2,3]' },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'All healthy.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    try {
      const res = await runSuperAgentToolLoop({
        goal: 'Check health',
        llm: { endpoint: 'http://127.0.0.1:9999/v1', model: 'mock-model', maxTurns: Number.NaN },
        tools: [],
        report,
        executeTool: async (_name, args) => {
          seenArgs.push(args);
          return { ok: true, contentText: '{"ok":true}', durationMs: 2, immuneAction: 'allow' };
        },
      });
      expect(res.ok).toBe(true);
      expect(res.finalAnswer).toBe('All healthy.');
      expect(seenArgs[0]).toEqual({});
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
