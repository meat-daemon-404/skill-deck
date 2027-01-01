import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeWorkspace,
  buildSecurityJunitXml,
  buildSecuritySarif,
  buildSecuritySarifJson,
  validateToolSchemas,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-gate-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('SARIF 2.1.0 & JUnit XML security-gate exporters', () => {
  it('builds valid OASIS SARIF 2.1.0 JSON covering lint, immune findings, and schema issues', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const schemaReport = validateToolSchemas([
      {
        name: 'exec_shell',
        description: 'Run shell command.',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
      },
    ]);

    const sarif = buildSecuritySarif({ report, schemaReport, toolVersion: '0.5.1' });
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs).toHaveLength(1);
    const run = sarif.runs[0]!;
    expect(run.tool.driver.name).toBe('SkillDeck');
    expect(run.tool.driver.version).toBe('0.5.1');
    expect(run.tool.driver.rules.length).toBeGreaterThan(0);

    const sources = new Set(run.results.map((r) => r.properties.source));
    expect(sources.has('lint')).toBe(true);
    expect(sources.has('agent-immune')).toBe(true);
    expect(sources.has('schema-validator')).toBe(true);

    // Every physicalLocation URI must use POSIX separators and no Windows drive prefix
    for (const res of run.results) {
      const uri = res.locations[0]!.physicalLocation.artifactLocation.uri;
      expect(uri).not.toContain('\\');
      expect(uri).not.toMatch(/^[A-Za-z]:\//);
    }

    const parsed = JSON.parse(buildSecuritySarifJson({ report, schemaReport }));
    expect(parsed.version).toBe('2.1.0');
  });

  it('produces clean empty-findings SARIF when workspace and schemas are spotless', () => {
    const base = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const cleanReport = {
      ...base,
      summary: {
        ...base.summary,
        quarantineSkillCount: 0,
      },
      issues: [],
      immune: {
        ...base.immune,
        findings: [],
        quarantineCount: 0,
        skillReports: base.immune.skillReports.map((sr) => ({
          ...sr,
          verdict: 'safe' as const,
          threatScore: 0,
          findings: [],
        })),
      },
    };
    const schemaReport = validateToolSchemas([
      {
        name: 'safe_lookup',
        description: 'Read-only lookup tool with validated parameters.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      },
    ]);
    const sarif = buildSecuritySarif({ report: cleanReport, schemaReport });
    expect(sarif.runs[0]!.results).toHaveLength(0);
    expect(sarif.runs[0]!.properties.quarantineSkillCount).toBe(0);

    const junit = buildSecurityJunitXml({ report: cleanReport, schemaReport });
    expect(junit).toContain('failures="0"');
    expect(junit).toContain('name="all_1_tools_compliant"');
  });

  it('maps critical/high immune findings to SARIF error and medium to warning', () => {
    const base = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const customReport = {
      ...base,
      issues: [],
      immune: {
        ...base.immune,
        findings: [
          {
            id: 'f1',
            ruleId: 'IMM001',
            severity: 'critical' as const,
            vector: 'prompt-injection' as const,
            targetId: 't1',
            targetName: 'bad-skill',
            filePath: 'C:\\demo\\bad\\SKILL.md',
            title: 'Prompt injection',
            evidence: 'ignore previous instructions',
            recommendation: 'Quarantine',
          },
          {
            id: 'f2',
            ruleId: 'IMM008',
            severity: 'medium' as const,
            vector: 'privilege-escalation' as const,
            targetId: 't2',
            targetName: 'mid-skill',
            filePath: 'skills/mid/SKILL.md',
            title: 'Broad perms',
            evidence: 'sudo',
            recommendation: 'Restrict',
          },
        ],
      },
    };
    const sarif = buildSecuritySarif({ report: customReport });
    const byRule = new Map(sarif.runs[0]!.results.map((r) => [r.ruleId, r]));
    expect(byRule.get('IMM001')!.level).toBe('error');
    expect(byRule.get('IMM001')!.locations[0]!.physicalLocation.artifactLocation.uri).toBe('demo/bad/SKILL.md');
    expect(byRule.get('IMM008')!.level).toBe('warning');
  });

  it('builds well-formed JUnit XML with XML escaping and quarantine failures', () => {
    const base = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const report = {
      ...base,
      issues: [
        {
          id: 'i1',
          ruleId: 'LINT-01',
          severity: 'error' as const,
          category: 'security' as const,
          targetType: 'skill' as const,
          targetId: 's1',
          targetName: 'xml<bad>&"name"',
          filePath: 'skills/bad.md',
          message: 'Bad <token> & "quote"',
          suggestion: 'Fix <it>',
        },
      ],
      immune: {
        ...base.immune,
        skillReports: [
          {
            skillId: 's1',
            skillName: 'evil<skill>',
            platform: 'codex' as const,
            verdict: 'quarantine' as const,
            threatScore: 95,
            findings: [
              {
                id: 'f1',
                ruleId: 'IMM001',
                severity: 'critical' as const,
                vector: 'prompt-injection' as const,
                targetId: 's1',
                targetName: 'evil<skill>',
                filePath: 'a.md',
                title: 'Injection & exfil',
                evidence: '<script>',
                recommendation: 'Remove',
              },
            ],
          },
        ],
      },
    };
    const xml = buildSecurityJunitXml({ report });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('name="skilldeck.agent_immune"');
    expect(xml).toContain('name="skilldeck.lint"');
    expect(xml).toContain('type="QUARANTINE"');
    expect(xml).toContain('evil&lt;skill&gt;');
    expect(xml).toContain('Bad &lt;token&gt; &amp; &quot;quote&quot;');
    expect(xml).not.toContain('evil<skill>');
  });

  it('includes skilldeck.schema failure entries when tool schema errors exist', () => {
    const base = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const schemaReport = validateToolSchemas([
      { name: 'broken_tool', description: 'Missing inputSchema entirely.' },
    ]);
    const xml = buildSecurityJunitXml({ report: { ...base, issues: [] }, schemaReport });
    expect(xml).toContain('name="skilldeck.schema"');
    expect(xml).toContain('SCHEMA-MISSING');
    expect(xml).toContain('failures="1"');
  });

  it('preserves URI normalization for file:// URLs and relative POSIX paths', () => {
    const base = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const sarif = buildSecuritySarif({
      report: {
        ...base,
        immune: { ...base.immune, findings: [] },
        issues: [
          {
            id: 'i1',
            ruleId: 'R1',
            severity: 'info',
            category: 'hygiene',
            targetType: 'skill',
            targetId: 's1',
            targetName: 'rel-skill',
            filePath: 'file:///workspace/skills/a/SKILL.md',
            message: 'Info note',
            suggestion: 'None',
          },
        ],
      },
    });
    expect(sarif.runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation.uri).toBe(
      'workspace/skills/a/SKILL.md',
    );
  });

  it('CLI scan --format sarif|junit writes valid files and fails under --strict on quarantined demo skills', () => {
    const dir = makeTempDir();
    const cli = path.resolve('packages/cli/dist/cli.js');
    const sarifOut = path.join(dir, 'out.sarif.json');
    const junitOut = path.join(dir, 'out.junit.xml');

    // Non-strict exits 0
    execFileSync(process.execPath, [cli, 'scan', '--demo', '--format', 'sarif', '--out', sarifOut]);
    execFileSync(process.execPath, [cli, 'scan', '--demo', '--format', 'junit', '--out', junitOut]);

    const sarif = JSON.parse(fs.readFileSync(sarifOut, 'utf8'));
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0].results.length).toBeGreaterThan(0);

    const junit = fs.readFileSync(junitOut, 'utf8');
    expect(junit).toContain('<testsuites name="SkillDeck Security Gate"');

    // --strict exits non-zero because demo workspace contains quarantined suspicious-helper
    let strictCode = 0;
    try {
      execFileSync(process.execPath, [cli, 'scan', '--demo', '--format', 'sarif', '--strict']);
    } catch (err: unknown) {
      strictCode = (err as { status?: number }).status ?? 1;
    }
    expect(strictCode).toBe(1);
  });

  it('CLI scan rejects unknown --format values cleanly', () => {
    const cli = path.resolve('packages/cli/dist/cli.js');
    let exitCode = 0;
    let stderr = '';
    try {
      execFileSync(process.execPath, [cli, 'scan', '--demo', '--format', 'yaml'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (err: unknown) {
      const e = err as { status?: number; stderr?: string };
      exitCode = e.status ?? 1;
      stderr = String(e.stderr ?? '');
    }
    expect(exitCode).toBe(1);
    expect(stderr).toContain('--format for scan must be text, json, sarif, or junit');
  });

  it('CLI scan --format junit stdout mode emits XML directly and --json --out writes file', () => {
    const dir = makeTempDir();
    const cli = path.resolve('packages/cli/dist/cli.js');
    const stdoutXml = execFileSync(process.execPath, [cli, 'scan', '--demo', '--format', 'junit'], {
      encoding: 'utf8',
    });
    expect(stdoutXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);

    const jsonOut = path.join(dir, 'scan.json');
    execFileSync(process.execPath, [cli, 'scan', '--demo', '--json', '--out', jsonOut]);
    const parsed = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
    expect(parsed.mode).toBe('demo');
    expect(parsed.summary.skillCount).toBeGreaterThan(0);
  });
});
