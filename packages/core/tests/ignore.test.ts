import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeWorkspace,
  applySkilldeckIgnore,
  buildSecurityJunitXml,
  buildSecuritySarif,
  findSkilldeckIgnoreFile,
  globToRegExp,
  loadSkilldeckIgnoreFile,
  parseSkilldeckIgnore,
  validateToolSchemas,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-ignore-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('.skilldeckignore parser & audit trail', () => {
  it('parses active rules with ruleId, path glob, target, reason, expires, and author', () => {
    const content = `
      # Comment line
      SD007 path="skills/legacy/**" target="LegacyAudit_V1" reason="Kept for baseline routing" expires=2027-12-31 author=alice
      IMM-* path:examples/** reason:"Fixture rule with # hash inside quotes" expires:2027-06-30 # trailing comment
    `;
    const parsed = parseSkilldeckIgnore(content, { now: '2027-01-02' });
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.diagnostics).toHaveLength(0);
    expect(parsed.rules[0]).toMatchObject({
      line: 3,
      ruleId: 'SD007',
      path: 'skills/legacy/**',
      target: 'LegacyAudit_V1',
      reason: 'Kept for baseline routing',
      expires: '2027-12-31',
      author: 'alice',
      active: true,
      expired: false,
      stale: false,
    });
    expect(parsed.rules[1]).toMatchObject({
      line: 4,
      ruleId: 'IMM-*',
      path: 'examples/**',
      reason: 'Fixture rule with # hash inside quotes',
      expires: '2027-06-30',
      active: true,
    });
  });

  it('rejects rules missing a required reason (fail-closed)', () => {
    const parsed = parseSkilldeckIgnore('SD007 path="skills/**" expires=2027-12-31', {
      now: '2027-01-02',
    });
    expect(parsed.rules).toHaveLength(1);
    expect(parsed.rules[0]!.active).toBe(false);
    expect(parsed.diagnostics.some((d) => d.code === 'IGNORE-MISSING-REASON' && d.severity === 'error')).toBe(true);
  });

  it('warns and deactivates expired rules while keeping soon-expiring rules active with stale warning', () => {
    const content = [
      'SD003 reason="Already expired exception" expires=2026-12-31',
      'SD004 reason="Expiring in 5 days" expires=2027-01-07',
      'SD006 reason="Still valid long-term" expires=2027-09-01',
    ].join('\n');
    const parsed = parseSkilldeckIgnore(content, { now: '2027-01-02', staleWarningDays: 14 });
    expect(parsed.rules[0]).toMatchObject({ active: false, expired: true, daysUntilExpiry: -2 });
    expect(parsed.rules[1]).toMatchObject({ active: true, expired: false, stale: true, daysUntilExpiry: 5 });
    expect(parsed.rules[2]).toMatchObject({ active: true, expired: false, stale: false });
    expect(parsed.diagnostics.map((d) => d.code)).toEqual(['IGNORE-EXPIRED', 'IGNORE-EXPIRING-SOON']);
  });

  it('warns when expires is omitted and rejects invalid calendar dates', () => {
    const content = [
      'SD007 reason="Permanent exception without date"',
      'SD008 reason="Bad Feb date" expires=2027-02-30',
      'SD009 reason="Malformed date" expires=not-a-date',
    ].join('\n');
    const parsed = parseSkilldeckIgnore(content, { now: '2027-01-02' });
    expect(parsed.rules[0]!.active).toBe(true);
    expect(parsed.rules[1]!.active).toBe(false);
    expect(parsed.rules[2]!.active).toBe(false);
    expect(parsed.diagnostics.map((d) => d.code)).toEqual([
      'IGNORE-NO-EXPIRES',
      'IGNORE-INVALID-EXPIRES',
      'IGNORE-INVALID-EXPIRES',
    ]);
  });

  it('rejects parent-directory traversal in path globs and malformed quotes/tokens', () => {
    const content = [
      'SD007 path="../secret/**" reason="Should fail traversal check" expires=2027-12-31',
      'SD008 reason="unclosed quote',
      'path="foo" reason="missing ruleId"',
      'SD009 unexpectedtoken reason="bad"',
    ].join('\n');
    const parsed = parseSkilldeckIgnore(content, { now: '2027-01-02' });
    expect(parsed.rules.every((r) => !r.active)).toBe(true);
    expect(parsed.diagnostics.map((d) => d.code)).toEqual([
      'IGNORE-INVALID-PATH',
      'IGNORE-SYNTAX-ERROR',
      'IGNORE-SYNTAX-ERROR',
      'IGNORE-SYNTAX-ERROR',
    ]);
  });

  it('supports unquoted multi-word reason clauses until the next known metadata key', () => {
    const parsed = parseSkilldeckIgnore(
      'SD007 path=skills/** reason=Temporary demo baseline waiver expires=2027-08-01',
      { now: '2027-01-02' },
    );
    expect(parsed.diagnostics).toHaveLength(0);
    expect(parsed.rules[0]).toMatchObject({
      ruleId: 'SD007',
      path: 'skills/**',
      reason: 'Temporary demo baseline waiver',
      expires: '2027-08-01',
      active: true,
    });
  });

  it('globToRegExp handles **, **/, *, ? and escapes regex metacharacters safely', () => {
    expect(globToRegExp('skills/**/SKILL.md').test('skills/a/b/SKILL.md')).toBe(true);
    expect(globToRegExp('skills/**/SKILL.md').test('skills/SKILL.md')).toBe(true);
    expect(globToRegExp('skills/*.md').test('skills/a/b.md')).toBe(false);
    expect(globToRegExp('file[1].md').test('file[1].md')).toBe(true);
    expect(globToRegExp('file[1].md').test('file1.md')).toBe(false);
    expect(globToRegExp('SD00?').test('SD007')).toBe(true);
    expect(globToRegExp('SD00?').test('SD0070')).toBe(false);
  });

  it('handles BOM prefix, empty files, and missing file I/O errors cleanly', () => {
    const bomParsed = parseSkilldeckIgnore('\uFEFF# header\n\nSD007 reason="BOM safe" expires=2027-12-31\n', {
      now: '2027-01-02',
    });
    expect(bomParsed.rules).toHaveLength(1);
    expect(bomParsed.diagnostics).toHaveLength(0);

    const missing = loadSkilldeckIgnoreFile(path.join(makeTempDir(), 'does-not-exist.ignore'));
    expect(missing.rules).toHaveLength(0);
    expect(missing.diagnostics[0]!.code).toBe('IGNORE-IO-ERROR');
  });

  it('findSkilldeckIgnoreFile discovers .skilldeckignore across root list', () => {
    const dirA = makeTempDir();
    const dirB = makeTempDir();
    expect(findSkilldeckIgnoreFile([dirA, dirB])).toBeNull();
    const target = path.join(dirB, '.skilldeckignore');
    fs.writeFileSync(target, 'SD007 reason="ok" expires=2027-12-31\n', 'utf8');
    expect(findSkilldeckIgnoreFile([dirA, dirB])).toBe(path.resolve(target));
  });

  it('applySkilldeckIgnore filters lint, immune, and schema findings and tracks unused rules', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const schemaReport = validateToolSchemas([
      {
        name: 'exec_shell',
        description: 'Run shell command.',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
      },
    ]);
    const ignore = parseSkilldeckIgnore(
      [
        'SD007 path="examples/demo-workspace/.codex/skills/monolithic-legacy-audit/**" reason="Keep legacy fixture" expires=2027-12-31',
        'IMM006 target="suspicious-helper" reason="Demo broad tool flag acknowledged" expires=2027-01-10',
        'SD104 reason="Expired waiver should NOT suppress" expires=2026-01-01',
        'SCHEMA-* target="exec_shell" reason="Schema waiver test" expires=2027-12-31',
        'SD999 reason="Unused rule tracking" expires=2027-12-31',
      ].join('\n'),
      { now: '2027-01-02', staleWarningDays: 14 },
    );

    const { filteredReport, filteredSchemaReport, auditTrail } = applySkilldeckIgnore({
      report,
      schemaReport,
      ignore,
    });

    expect(filteredReport.issues.some((i) => i.ruleId === 'SD007')).toBe(false);
    // Expired SD104 must remain unsuppressed
    expect(filteredReport.issues.some((i) => i.ruleId === 'SD104')).toBe(true);
    // IMM006 suppressed, but critical IMM001/IMM002 keep suspicious-helper quarantined
    expect(filteredReport.immune.findings.some((f) => f.ruleId === 'IMM006')).toBe(false);
    expect(filteredReport.summary.quarantineSkillCount).toBe(1);
    expect(auditTrail.suppressedLintCount).toBe(1);
    expect(auditTrail.suppressedImmuneCount).toBe(1);
    expect(auditTrail.suppressedSchemaCount).toBeGreaterThanOrEqual(1);
    expect(filteredSchemaReport!.issues).toHaveLength(0);
    expect(auditTrail.rulesExpired).toBe(1);
    expect(auditTrail.rulesStale).toBe(1);
    expect(auditTrail.unusedRuleCount).toBe(1);
    expect(auditTrail.unusedRules[0]!.ruleId).toBe('SD999');
  });

  it('updates skill verdict when all immune findings on a quarantined skill are suppressed', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const ignore = parseSkilldeckIgnore(
      'IMM* target="suspicious-helper" reason="Full demo quarantine waiver" expires=2027-12-31',
      { now: '2027-01-02' },
    );
    const { filteredReport, auditTrail } = applySkilldeckIgnore({ report, ignore });
    expect(filteredReport.summary.quarantineSkillCount).toBe(0);
    expect(filteredReport.immune.findings).toHaveLength(0);
    expect(auditTrail.suppressedImmuneCount).toBe(report.immune.findings.length);
  });

  it('integrates suppressions and diagnostics into SARIF 2.1.0 and JUnit XML audit trails', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const ignore = parseSkilldeckIgnore(
      [
        'SD007 path="examples/demo-workspace/**" reason="Baseline demo rule" expires=2027-12-31 author=secops',
        'SD104 reason="Old waiver" expires=2026-01-01',
      ].join('\n'),
      { now: '2027-01-02' },
    );
    const { filteredReport, auditTrail } = applySkilldeckIgnore({ report, ignore });

    const sarif = buildSecuritySarif({ report: filteredReport, ignoreAudit: auditTrail });
    const run = sarif.runs[0]!;
    expect(run.properties.suppressedCount).toBe(1);
    expect(run.properties.expiredIgnoreRules).toBe(1);
    const suppressedRes = run.results.find((r) => r.ruleId === 'SD007');
    expect(suppressedRes?.suppressions).toEqual([
      {
        kind: 'external',
        status: 'accepted',
        justification: 'Baseline demo rule | expires: 2027-12-31 | author: secops',
      },
    ]);
    expect(run.invocations?.[0]?.toolExecutionNotifications.some((n) => n.descriptor.id === 'IGNORE-EXPIRED')).toBe(
      true,
    );

    const junit = buildSecurityJunitXml({ report: filteredReport, ignoreAudit: auditTrail });
    expect(junit).toContain('name="skilldeck.suppressions"');
    expect(junit).toContain('skipped="1"');
    expect(junit).toContain('<skipped message="Suppressed (lint) line 1: Baseline demo rule (expires: 2027-12-31)" />');
    expect(junit).toContain('IGNORE-EXPIRED [line 2]');
  });

  it('CLI scan auto-discovers demo .skilldeckignore and supports --no-ignore & --ignore flags', () => {
    const cli = path.resolve('packages/cli/dist/cli.js');
    const dir = makeTempDir();

    const withIgnoreOut = execFileSync(process.execPath, [cli, 'scan', '--demo', '--format', 'json'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    const withIgnore = JSON.parse(withIgnoreOut) as {
      issues: Array<{ ruleId: string }>;
      suppressions?: { suppressedCount: number; rulesExpired: number };
    };
    expect(withIgnore.suppressions?.suppressedCount).toBe(1);
    expect(withIgnore.suppressions?.rulesExpired).toBe(1);
    expect(withIgnore.issues.some((i) => i.ruleId === 'SD007')).toBe(false);
    expect(withIgnore.issues.some((i) => i.ruleId === 'SD104')).toBe(true);

    const noIgnoreOut = execFileSync(process.execPath, [cli, 'scan', '--demo', '--no-ignore', '--format', 'json'], {
      encoding: 'utf8',
    });
    const noIgnore = JSON.parse(noIgnoreOut) as {
      issues: Array<{ ruleId: string }>;
      suppressions?: unknown;
    };
    expect(noIgnore.suppressions).toBeUndefined();
    expect(noIgnore.issues.some((i) => i.ruleId === 'SD007')).toBe(true);

    // Explicit --ignore writing SARIF file
    const customIgnore = path.join(dir, 'custom.ignore');
    fs.writeFileSync(customIgnore, 'SD006 reason="Custom override" expires=2027-12-31\n', 'utf8');
    const sarifOut = path.join(dir, 'gate.sarif.json');
    execFileSync(process.execPath, [cli, 'scan', '--demo', '--ignore', customIgnore, '--format', 'sarif', '--out', sarifOut]);
    const sarif = JSON.parse(fs.readFileSync(sarifOut, 'utf8'));
    expect(sarif.runs[0].properties.suppressedCount).toBe(1);
    expect(sarif.runs[0].results.find((r: { ruleId: string }) => r.ruleId === 'SD006').suppressions).toHaveLength(1);
  });

  it('CLI scan --ignore fails cleanly when flag value is missing', () => {
    const cli = path.resolve('packages/cli/dist/cli.js');
    let status = 0;
    let stderr = '';
    try {
      execFileSync(process.execPath, [cli, 'scan', '--demo', '--ignore'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (err: unknown) {
      const e = err as { status?: number; stderr?: string };
      status = e.status ?? 1;
      stderr = String(e.stderr ?? '');
    }
    expect(status).toBe(1);
    expect(stderr).toContain('--ignore requires a file path');
  });
});
