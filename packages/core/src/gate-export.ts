import type { IgnoreAuditTrail, SuppressedFindingRecord } from './ignore.js';
import type { ImmuneFinding, LintIssue, WorkspaceReport } from './types.js';
import type { SchemaValidationReport } from './schema-validator.js';

export interface SecurityGateExportInput {
  report: WorkspaceReport;
  schemaReport?: SchemaValidationReport;
  ignoreAudit?: IgnoreAuditTrail;
  toolVersion?: string;
}

export interface SarifSuppression {
  kind: 'external';
  status: 'accepted';
  justification: string;
}

export interface SarifNotification {
  level: 'error' | 'warning' | 'note';
  message: { text: string };
  descriptor: { id: string };
  properties?: Record<string, unknown>;
}

export interface SarifRuleDescriptor {
  id: string;
  name: string;
  shortDescription: { text: string };
  defaultConfiguration: { level: 'error' | 'warning' | 'note' };
  properties: { category: string; tags: string[] };
}

export interface SarifResult {
  ruleId: string;
  level: 'error' | 'warning' | 'note';
  message: { text: string };
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string; uriBaseId: string };
      region: { startLine: number };
    };
  }>;
  suppressions?: SarifSuppression[];
  properties: Record<string, unknown>;
}

export interface SarifReport {
  $schema: string;
  version: '2.1.0';
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: SarifRuleDescriptor[];
      };
    };
    results: SarifResult[];
    invocations?: Array<{
      executionSuccessful: boolean;
      toolExecutionNotifications: SarifNotification[];
    }>;
    properties: {
      mode: WorkspaceReport['mode'];
      generatedAt: string;
      healthScore: number;
      immunityScore: number;
      skillCount: number;
      mcpServerCount: number;
      quarantineSkillCount: number;
      schemaComplianceScore: number;
      suppressedCount?: number;
      expiredIgnoreRules?: number;
      staleIgnoreRules?: number;
      ignoreDiagnosticsCount?: number;
    };
  }>;
}

function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function normalizeArtifactUri(filePath: string | undefined, fallback: string): string {
  const raw = String(filePath || fallback || 'workspace').trim();
  const posix = raw.replace(/\\/g, '/').replace(/^file:\/\/\/?/i, '');
  // Keep relative paths clean and prevent absolute Windows drive prefixes leaking into SARIF URIs
  const withoutDrive = posix.replace(/^[A-Za-z]:\//, '');
  const trimmed = withoutDrive.replace(/^\/+/, '').replace(/^\.\//, '');
  return trimmed || 'workspace';
}

function mapLintLevel(severity: LintIssue['severity']): 'error' | 'warning' | 'note' {
  if (severity === 'error') return 'error';
  if (severity === 'warning') return 'warning';
  return 'note';
}

function mapImmuneLevel(severity: ImmuneFinding['severity']): 'error' | 'warning' | 'note' {
  if (severity === 'critical' || severity === 'high') return 'error';
  if (severity === 'medium') return 'warning';
  return 'note';
}

/**
 * Builds an OASIS SARIF 2.1.0 security-gate report combining SkillDeck lint issues,
 * Agent-Immune static findings, and optional MCP tool schema compliance issues.
 */
export function buildSecuritySarif(input: SecurityGateExportInput): SarifReport {
  const { report, schemaReport, ignoreAudit, toolVersion = '0.6.0' } = input;
  const rulesMap = new Map<string, SarifRuleDescriptor>();
  const results: SarifResult[] = [];

  const ensureRule = (
    id: string,
    name: string,
    desc: string,
    level: 'error' | 'warning' | 'note',
    category: string,
    tags: string[],
  ) => {
    if (!rulesMap.has(id)) {
      rulesMap.set(id, {
        id,
        name,
        shortDescription: { text: desc },
        defaultConfiguration: { level },
        properties: { category, tags },
      });
    }
  };

  for (const issue of report.issues) {
    const level = mapLintLevel(issue.severity);
    ensureRule(
      issue.ruleId,
      issue.ruleId,
      issue.message,
      level,
      issue.category,
      ['skilldeck', 'lint', issue.category],
    );
    results.push({
      ruleId: issue.ruleId,
      level,
      message: {
        text: `[${issue.targetName}] ${issue.message}${issue.suggestion ? ` Suggestion: ${issue.suggestion}` : ''}`,
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: {
              uri: normalizeArtifactUri(issue.filePath, issue.targetName),
              uriBaseId: '%SRCROOT%',
            },
            region: { startLine: 1 },
          },
        },
      ],
      properties: {
        source: 'lint',
        category: issue.category,
        targetType: issue.targetType,
        targetName: issue.targetName,
        severity: issue.severity,
      },
    });
  }

  for (const finding of report.immune.findings) {
    const level = mapImmuneLevel(finding.severity);
    ensureRule(
      finding.ruleId,
      finding.title,
      finding.title,
      level,
      'security',
      ['skilldeck', 'agent-immune', finding.vector],
    );
    results.push({
      ruleId: finding.ruleId,
      level,
      message: {
        text: `[${finding.targetName}] ${finding.title} (${finding.vector}). Evidence: ${finding.evidence}`,
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: {
              uri: normalizeArtifactUri(finding.filePath, finding.targetName),
              uriBaseId: '%SRCROOT%',
            },
            region: { startLine: 1 },
          },
        },
      ],
      properties: {
        source: 'agent-immune',
        vector: finding.vector,
        severity: finding.severity,
        targetName: finding.targetName,
        recommendation: finding.recommendation,
      },
    });
  }

  if (schemaReport) {
    for (const issue of schemaReport.issues) {
      const level = mapLintLevel(issue.severity);
      ensureRule(
        issue.code,
        issue.code,
        issue.message,
        level,
        'mcp-schema',
        ['skilldeck', 'mcp', 'schema'],
      );
      results.push({
        ruleId: issue.code,
        level,
        message: {
          text: `[${issue.toolName}${issue.parameter ? `.${issue.parameter}` : ''}] ${issue.message}`,
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: {
                uri: `mcp-tools/${normalizeArtifactUri(issue.toolName, 'tool')}`,
                uriBaseId: '%SRCROOT%',
              },
              region: { startLine: 1 },
            },
          },
        ],
        properties: {
          source: 'schema-validator',
          toolName: issue.toolName,
          parameter: issue.parameter ?? null,
          severity: issue.severity,
        },
      });
    }
  }

  const formatJustification = (s: SuppressedFindingRecord): string => {
    const parts = [s.reason];
    if (s.expires) parts.push(`expires: ${s.expires}`);
    if (s.author) parts.push(`author: ${s.author}`);
    if (s.stale) parts.push('EXPIRING_SOON');
    return parts.join(' | ');
  };

  if (ignoreAudit) {
    for (const s of ignoreAudit.suppressedFindings) {
      const level =
        s.severity === 'error' || s.severity === 'critical' || s.severity === 'high'
          ? 'error'
          : s.severity === 'warning' || s.severity === 'medium'
            ? 'warning'
            : 'note';
      ensureRule(
        s.ruleId,
        s.ruleId,
        s.message,
        level,
        s.source === 'schema-validator' ? 'mcp-schema' : s.source === 'agent-immune' ? 'security' : 'lint',
        ['skilldeck', 'suppressed', s.source],
      );
      results.push({
        ruleId: s.ruleId,
        level,
        message: { text: `[${s.targetName}] ${s.message}` },
        locations: [
          {
            physicalLocation: {
              artifactLocation: {
                uri: normalizeArtifactUri(s.filePath, s.targetName),
                uriBaseId: '%SRCROOT%',
              },
              region: { startLine: 1 },
            },
          },
        ],
        suppressions: [
          {
            kind: 'external',
            status: 'accepted',
            justification: formatJustification(s),
          },
        ],
        properties: {
          source: s.source,
          targetName: s.targetName,
          severity: s.severity,
          suppressedByLine: s.suppressionLine,
          suppressedExpires: s.expires ?? null,
          suppressedStale: s.stale,
        },
      });
    }
  }

  const notifications: SarifNotification[] = (ignoreAudit?.diagnostics ?? []).map((d) => ({
    level: d.severity === 'error' ? 'error' : 'warning',
    descriptor: { id: d.code },
    message: { text: `${d.line > 0 ? `.skilldeckignore:${d.line}: ` : ''}${d.message}` },
    properties: {
      sourcePath: ignoreAudit?.sourcePath ?? null,
      line: d.line,
    },
  }));

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'SkillDeck',
            version: toolVersion,
            informationUri: 'https://github.com/meat-daemon-404/skill-deck',
            rules: Array.from(rulesMap.values()),
          },
        },
        results,
        ...(notifications.length > 0
          ? {
              invocations: [
                {
                  executionSuccessful: true,
                  toolExecutionNotifications: notifications,
                },
              ],
            }
          : {}),
        properties: {
          mode: report.mode,
          generatedAt: report.generatedAt,
          healthScore: report.summary.healthScore,
          immunityScore: report.immune.immunityScore,
          skillCount: report.summary.skillCount,
          mcpServerCount: report.summary.mcpServerCount,
          quarantineSkillCount: report.summary.quarantineSkillCount,
          schemaComplianceScore: schemaReport?.complianceScore ?? 100,
          ...(ignoreAudit
            ? {
                suppressedCount: ignoreAudit.suppressedCount,
                expiredIgnoreRules: ignoreAudit.rulesExpired,
                staleIgnoreRules: ignoreAudit.rulesStale,
                ignoreDiagnosticsCount: ignoreAudit.diagnostics.length,
              }
            : {}),
        },
      },
    ],
  };
}

/**
 * Formats a SARIF 2.1.0 security-gate report as indented JSON.
 */
export function buildSecuritySarifJson(input: SecurityGateExportInput): string {
  return `${JSON.stringify(buildSecuritySarif(input), null, 2)}\n`;
}

/**
 * Generates CI-compatible JUnit XML covering SkillDeck per-skill immune verdicts,
 * workspace lint checks, MCP secret hygiene, and tool schema compliance.
 */
export function buildSecurityJunitXml(input: SecurityGateExportInput): string {
  const { report, schemaReport, ignoreAudit } = input;
  const suites: Array<{ name: string; tests: number; failures: number; skipped: number; xml: string }> = [];

  // Suite 1: Agent-Immune skill verdicts
  const immuneCases: string[] = [];
  let immuneFailures = 0;
  for (const sr of report.immune.skillReports) {
    const cls = `skilldeck.immune.${sr.platform}`;
    const name = escapeXml(sr.skillName);
    if (sr.verdict === 'quarantine') {
      immuneFailures += 1;
      const summary = sr.findings.map((f) => `${f.ruleId}: ${f.title}`).join('; ') || 'Quarantined skill';
      immuneCases.push(
        `    <testcase classname="${escapeXml(cls)}" name="${name}" time="0.001">\n` +
          `      <failure type="QUARANTINE" message="${escapeXml(summary)}">${escapeXml(
            `Threat score ${sr.threatScore}/100. Findings: ${summary}`,
          )}</failure>\n` +
          `    </testcase>`,
      );
    } else {
      immuneCases.push(`    <testcase classname="${escapeXml(cls)}" name="${name}" time="0.001" />`);
    }
  }
  suites.push({
    name: 'skilldeck.agent_immune',
    tests: report.immune.skillReports.length,
    failures: immuneFailures,
    skipped: 0,
    xml:
      `  <testsuite name="skilldeck.agent_immune" tests="${report.immune.skillReports.length}" failures="${immuneFailures}" errors="0" skipped="0">\n` +
      (immuneCases.length ? `${immuneCases.join('\n')}\n` : '') +
      `  </testsuite>`,
  });

  // Suite 2: Workspace lint checks (error-severity issues fail CI gate)
  const lintCases: string[] = [];
  let lintFailures = 0;
  for (const issue of report.issues) {
    const cls = `skilldeck.lint.${issue.category}`;
    const tcName = `${issue.ruleId} [${issue.targetName}]`;
    if (issue.severity === 'error') {
      lintFailures += 1;
      lintCases.push(
        `    <testcase classname="${escapeXml(cls)}" name="${escapeXml(tcName)}" time="0.001">\n` +
          `      <failure type="${escapeXml(issue.ruleId)}" message="${escapeXml(issue.message)}">${escapeXml(
            `${issue.message}\nSuggestion: ${issue.suggestion}`,
          )}</failure>\n` +
          `    </testcase>`,
      );
    } else {
      lintCases.push(`    <testcase classname="${escapeXml(cls)}" name="${escapeXml(tcName)}" time="0.001" />`);
    }
  }
  if (lintCases.length === 0) {
    lintCases.push('    <testcase classname="skilldeck.lint" name="no_lint_issues" time="0.001" />');
  }
  suites.push({
    name: 'skilldeck.lint',
    tests: lintCases.length,
    failures: lintFailures,
    skipped: 0,
    xml:
      `  <testsuite name="skilldeck.lint" tests="${lintCases.length}" failures="${lintFailures}" errors="0" skipped="0">\n` +
      `${lintCases.join('\n')}\n` +
      `  </testsuite>`,
  });

  // Suite 3: MCP Tool Schema compliance
  if (schemaReport) {
    const schemaCases: string[] = [];
    let schemaFailures = 0;
    if (schemaReport.issues.length === 0) {
      schemaCases.push(
        `    <testcase classname="skilldeck.schema" name="all_${schemaReport.checkedTools}_tools_compliant" time="0.001" />`,
      );
    } else {
      for (const issue of schemaReport.issues) {
        const tcName = `${issue.code} [${issue.toolName}${issue.parameter ? `.${issue.parameter}` : ''}]`;
        if (issue.severity === 'error') {
          schemaFailures += 1;
          schemaCases.push(
            `    <testcase classname="skilldeck.schema" name="${escapeXml(tcName)}" time="0.001">\n` +
              `      <failure type="${escapeXml(issue.code)}" message="${escapeXml(issue.message)}">${escapeXml(issue.message)}</failure>\n` +
              `    </testcase>`,
          );
        } else {
          schemaCases.push(`    <testcase classname="skilldeck.schema" name="${escapeXml(tcName)}" time="0.001" />`);
        }
      }
    }
    suites.push({
      name: 'skilldeck.schema',
      tests: schemaCases.length,
      failures: schemaFailures,
      skipped: 0,
      xml:
        `  <testsuite name="skilldeck.schema" tests="${schemaCases.length}" failures="${schemaFailures}" errors="0" skipped="0">\n` +
        `${schemaCases.join('\n')}\n` +
        `  </testsuite>`,
    });
  }

  // Suite 4: .skilldeckignore suppressions & diagnostics audit trail
  if (ignoreAudit && (ignoreAudit.suppressedFindings.length > 0 || ignoreAudit.diagnostics.length > 0)) {
    const supCases: string[] = [];
    let supSkipped = 0;
    for (const s of ignoreAudit.suppressedFindings) {
      supSkipped += 1;
      const meta = `Suppressed (${s.source}) line ${s.suppressionLine}: ${s.reason}${s.expires ? ` (expires: ${s.expires})` : ''}`;
      supCases.push(
        `    <testcase classname="skilldeck.suppressions" name="${escapeXml(`${s.ruleId} [${s.targetName}]`)}" time="0.001">\n` +
          `      <skipped message="${escapeXml(meta)}" />\n` +
          `    </testcase>`,
      );
    }
    for (const d of ignoreAudit.diagnostics) {
      const tcName = `${d.code} [line ${d.line}]`;
      supCases.push(
        `    <testcase classname="skilldeck.suppressions.diagnostics" name="${escapeXml(tcName)}" time="0.001">\n` +
          `      <system-out>${escapeXml(d.message)}</system-out>\n` +
          `    </testcase>`,
      );
    }
    suites.push({
      name: 'skilldeck.suppressions',
      tests: supCases.length,
      failures: 0,
      skipped: supSkipped,
      xml:
        `  <testsuite name="skilldeck.suppressions" tests="${supCases.length}" failures="0" errors="0" skipped="${supSkipped}">\n` +
        `${supCases.join('\n')}\n` +
        `  </testsuite>`,
    });
  }

  const totalTests = suites.reduce((sum, s) => sum + s.tests, 0);
  const totalFailures = suites.reduce((sum, s) => sum + s.failures, 0);
  const totalSkipped = suites.reduce((sum, s) => sum + s.skipped, 0);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<testsuites name="SkillDeck Security Gate" tests="${totalTests}" failures="${totalFailures}" errors="0" skipped="${totalSkipped}">\n` +
    `${suites.map((s) => s.xml).join('\n')}\n` +
    `</testsuites>\n`
  );
}
