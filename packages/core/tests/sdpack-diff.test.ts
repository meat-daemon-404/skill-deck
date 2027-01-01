import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SDPACK_SCHEMA,
  analyzeWorkspace,
  buildSdpack,
  computeSdpackRootHash,
  diffPolicySnapshots,
  formatPolicyDiffMarkdown,
  isSafeRelativePackPath,
  readAndVerifySdpackFile,
  sha256Hex,
  verifySdpack,
  writeSdpackFile,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-sdpack-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('.sdpack bundle export & SHA-256 integrity verifier', () => {
  it('builds a valid deterministic bundle with secrets redacted and round-trips through disk', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const bundle = buildSdpack({
      target: 'claude-code',
      skills: report.skills,
      mcpServers: report.mcpServers,
      healthScore: report.summary.healthScore,
      immunityScore: report.summary.immunityScore,
      createdAt: '2027-01-01T00:00:00.000Z',
    });

    expect(bundle.schema).toBe(SDPACK_SCHEMA);
    expect(bundle.summary.fileCount).toBe(bundle.files.length);
    expect(bundle.manifest.entries.length).toBe(bundle.files.length);
    expect(bundle.manifest.rootHash).toBe(computeSdpackRootHash(bundle.manifest.entries));
    // Known demo secret must be redacted before packing
    expect(JSON.stringify(bundle)).not.toContain('sk-demo-9876543210abcdefghijklmnop');

    const dir = makeTempDir();
    const outPath = path.join(dir, 'nested', 'demo.sdpack');
    const written = writeSdpackFile(bundle, outPath);
    expect(fs.existsSync(written)).toBe(true);
    expect(fs.readdirSync(path.dirname(written)).some((f) => f.endsWith('.tmp'))).toBe(false);

    const verified = readAndVerifySdpackFile(written, { strict: true });
    expect(verified.valid).toBe(true);
    expect(verified.errors).toHaveLength(0);
    expect(verified.warnings).toHaveLength(0);
    expect(verified.rootHash).toBe(bundle.manifest.rootHash);
    expect(verified.computedRootHash).toBe(bundle.manifest.rootHash);
  });

  it('rejects tampered file content, size mismatch, rootHash mismatch, extra/missing files, and unsafe paths', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const base = buildSdpack({
      target: 'portable-json',
      skills: report.skills.slice(0, 2),
      mcpServers: [],
      createdAt: '2027-01-01T00:00:00.000Z',
    });

    // Tampered file content
    const tampered = structuredClone(base);
    tampered.files[0]!.content += '\n# injected';
    const r1 = verifySdpack(tampered);
    expect(r1.valid).toBe(false);
    expect(r1.errors.some((e) => e.code === 'SDPACK-HASH-MISMATCH')).toBe(true);
    expect(r1.errors.some((e) => e.code === 'SDPACK-SIZE-MISMATCH')).toBe(true);
    expect(r1.errors.some((e) => e.code === 'SDPACK-ROOT-HASH-MISMATCH')).toBe(true);

    // Extra undeclared file
    const extra = structuredClone(base);
    extra.files.push({ path: 'evil.md', bytes: 2, sha256: '00', content: 'hi' });
    const r2 = verifySdpack(extra);
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.code === 'SDPACK-MANIFEST-EXTRA')).toBe(true);

    // Missing file declared in manifest
    const missing = structuredClone(base);
    missing.files = [];
    const r3 = verifySdpack(missing);
    expect(r3.valid).toBe(false);
    expect(r3.errors.some((e) => e.code === 'SDPACK-MANIFEST-MISSING')).toBe(true);

    // Unsafe traversal path & duplicate
    const unsafe = structuredClone(base);
    unsafe.files.push({ path: '../escape.md', bytes: 1, sha256: 'aa', content: 'x' });
    const r4 = verifySdpack(unsafe);
    expect(r4.valid).toBe(false);
    expect(r4.errors.some((e) => e.code === 'SDPACK-UNSAFE-PATH')).toBe(true);

    expect(isSafeRelativePackPath('skills/a/SKILL.md')).toBe(true);
    expect(isSafeRelativePackPath('../evil')).toBe(false);
    expect(isSafeRelativePackPath('/etc/passwd')).toBe(false);
    expect(isSafeRelativePackPath('C:/Windows/win.ini')).toBe(false);
    expect(isSafeRelativePackPath('a\\b.md')).toBe(false);
  });

  it('flags residual unredacted secrets as warnings (and fails in strict mode)', () => {
    const content = 'token: sk-proj-0123456789abcdefghij\n';
    const buf = Buffer.from(content, 'utf8');
    const bundle = {
      schema: SDPACK_SCHEMA,
      packVersion: '0.5.0',
      createdAt: '2027-01-01T00:00:00.000Z',
      target: 'portable-json' as const,
      summary: { skillCount: 0, mcpCount: 0, fileCount: 1, totalBytes: buf.byteLength, redactedSecretCount: 0 },
      manifest: {
        algorithm: 'sha256' as const,
        entries: [{ path: 'leaked.txt', bytes: buf.byteLength, sha256: '' }],
        rootHash: '',
      },
      files: [{ path: 'leaked.txt', bytes: buf.byteLength, sha256: '', content }],
    };
    const rebuilt = buildSdpack({ target: 'portable-json', skills: [], mcpServers: [] });
    const sha = sha256Hex(buf);
    bundle.files[0]!.sha256 = sha;
    bundle.manifest.entries[0]!.sha256 = sha;
    bundle.manifest.rootHash = computeSdpackRootHash(bundle.manifest.entries);
    expect(rebuilt.schema).toBe(SDPACK_SCHEMA);

    const nonStrict = verifySdpack(bundle, { strict: false });
    expect(nonStrict.valid).toBe(true);
    expect(nonStrict.warnings.some((w) => w.code === 'SDPACK-SECRET-LEAK')).toBe(true);

    const strict = verifySdpack(bundle, { strict: true });
    expect(strict.valid).toBe(false);
  });

  it('rejects malformed JSON files and invalid schema payloads', () => {
    expect(verifySdpack(null).valid).toBe(false);
    expect(verifySdpack({ schema: 'wrong' }).valid).toBe(false);

    const dir = makeTempDir();
    const badPath = path.join(dir, 'corrupt.sdpack');
    fs.writeFileSync(badPath, '{not json', 'utf8');
    const res = readAndVerifySdpackFile(badPath);
    expect(res.valid).toBe(false);
    expect(res.errors[0]?.code).toBe('SDPACK-INVALID-SCHEMA');
  });
});

describe('policy diff engine', () => {
  it('passes when baseline and candidate are identical', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const diff = diffPolicySnapshots(report, report);
    expect(diff.gatePassed).toBe(true);
    expect(diff.regressions).toHaveLength(0);
    expect(diff.scoreDeltas.healthScore).toBe(0);
    expect(diff.scoreDeltas.alwaysOnTokens).toBe(0);
    const md = formatPolicyDiffMarkdown(diff);
    expect(md).toContain('# SkillDeck Policy Diff Report');
    expect(md).toContain('**PASS**');
  });

  it('detects regressions (new quarantine skill, immunity drop, secret leak, token spike, high finding)', () => {
    const base = {
      summary: { healthScore: 95, immunityScore: 98, errorCount: 0, warningCount: 0, quarantineSkillCount: 0, secretFindingCount: 0 },
      budget: { totalAlwaysOnTokens: 1000 },
      mcpServers: [{ name: 'fs', secretCount: 0 }],
      immune: {
        skillReports: [{ skillName: 'deploy', verdict: 'safe', riskScore: 0 }],
        findings: [],
        activeAntibodies: [{ id: 'ab-1' }],
        agentImmuneBridge: { activePitfallCount: 1, pitfallAntibodies: [{ id: 'p-1' }] },
      },
    };
    const cand = {
      summary: { healthScore: 70, immunityScore: 50, errorCount: 2, warningCount: 1, quarantineSkillCount: 1, secretFindingCount: 1 },
      budget: { totalAlwaysOnTokens: 2800 },
      mcpServers: [{ name: 'fs', secretCount: 1 }],
      immune: {
        skillReports: [
          { skillName: 'deploy', verdict: 'caution', riskScore: 40 },
          { skillName: 'evil', verdict: 'quarantine', riskScore: 95 },
        ],
        findings: [{ ruleId: 'IMM001', targetName: 'evil', severity: 'critical', title: 'Prompt injection' }],
        activeAntibodies: [{ id: 'ab-1' }, { id: 'ab-2' }],
        agentImmuneBridge: { activePitfallCount: 2, pitfallAntibodies: [{ id: 'p-1' }, { id: 'p-2' }] },
      },
    };

    const diff = diffPolicySnapshots(base, cand, { maxTokenDelta: 500 });
    expect(diff.gatePassed).toBe(false);
    const codes = new Set(diff.regressions.map((r) => r.code));
    expect(codes.has('POLICY-NEW-QUARANTINE')).toBe(true);
    expect(codes.has('POLICY-VERDICT-DEGRADED')).toBe(true);
    expect(codes.has('POLICY-NEW-SECRET')).toBe(true);
    expect(codes.has('POLICY-NEW-FINDING')).toBe(true);
    expect(codes.has('POLICY-IMMUNITY-DROP')).toBe(true);
    expect(codes.has('POLICY-HEALTH-DROP')).toBe(true);
    expect(codes.has('POLICY-NEW-ERROR')).toBe(true);
    expect(codes.has('POLICY-TOKEN-BUDGET-SPIKE')).toBe(true);
    expect(diff.antibodies.added).toContain('sec:ab-2');
    expect(diff.antibodies.added).toContain('pitfall:p-2');

    const md = formatPolicyDiffMarkdown(diff);
    expect(md).toContain('**FAIL**');
    expect(md).toContain('POLICY-NEW-QUARANTINE');
  });

  it('tracks improvements and respects failOnWarning for warning-only diffs', () => {
    const base = {
      summary: { healthScore: 90, immunityScore: 80, errorCount: 0, warningCount: 2 },
      budget: { totalAlwaysOnTokens: 1000 },
      mcpServers: [{ name: 'api', secretCount: 1 }],
      immune: {
        skillReports: [{ skillName: 'helper', verdict: 'caution', riskScore: 30 }],
        findings: [{ ruleId: 'IMM006', targetName: 'helper', severity: 'medium', title: 'Broad perms' }],
      },
    };
    const improved = {
      summary: { healthScore: 96, immunityScore: 100, errorCount: 0, warningCount: 0 },
      budget: { totalAlwaysOnTokens: 900 },
      mcpServers: [{ name: 'api', secretCount: 0 }],
      immune: {
        skillReports: [{ skillName: 'helper', verdict: 'safe', riskScore: 0 }],
        findings: [],
      },
    };
    const diff = diffPolicySnapshots(base, improved);
    expect(diff.gatePassed).toBe(true);
    expect(diff.improvements.length).toBeGreaterThanOrEqual(4);

    // Warning-only health drop passes normally, fails under failOnWarning
    const warnOnly = diffPolicySnapshots(improved, { ...improved, summary: { ...improved.summary, healthScore: 92 } });
    expect(warnOnly.gatePassed).toBe(true);
    const strictWarn = diffPolicySnapshots(
      improved,
      { ...improved, summary: { ...improved.summary, healthScore: 92 } },
      { failOnWarning: true },
    );
    expect(strictWarn.gatePassed).toBe(false);
  });
});
