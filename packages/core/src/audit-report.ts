import type { SchemaValidationReport } from './schema-validator.js';
import type { QuarantineItem, WorkspaceReport } from './types.js';

export interface SecurityAuditInput {
  report: WorkspaceReport;
  quarantineQueue?: QuarantineItem[];
  blockedTraceCount?: number;
  schemaReport?: SchemaValidationReport;
  generatedAt?: string;
}

export interface SecurityAuditSnapshot {
  generatedAt: string;
  mode: WorkspaceReport['mode'];
  healthScore: number;
  immunityScore: number;
  riskDistribution: {
    safe: number;
    caution: number;
    quarantine: number;
    totalSkills: number;
  };
  interceptions: {
    blockedTraces: number;
    quarantineTotal: number;
    quarantinePending: number;
    quarantineApproved: number;
    quarantineRejected: number;
    quarantineImmunized: number;
  };
  antibodies: {
    builtinSecurity: number;
    learnedSecurity: number;
    activePitfallCount: number;
    totalPitfallHits: number;
  };
  secrets: {
    totalRedactedHits: number;
    affectedServers: Array<{ name: string; platform: string; count: number; patterns: string[] }>;
  };
  schema: {
    checkedTools: number;
    valid: boolean;
    errorCount: number;
    warningCount: number;
    infoCount: number;
    complianceScore: number;
    issues: SchemaValidationReport['issues'];
  };
  topFindings: WorkspaceReport['immune']['findings'];
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildSecurityAuditData(input: SecurityAuditInput): SecurityAuditSnapshot {
  const { report } = input;
  const quarantineQueue = Array.isArray(input.quarantineQueue) ? input.quarantineQueue : [];
  const affectedServers = report.mcpServers
    .filter((m) => Array.isArray(m.secretFindings) && m.secretFindings.length > 0)
    .map((m) => ({
      name: m.name,
      platform: m.platform,
      count: m.secretFindings.length,
      patterns: Array.from(new Set(m.secretFindings.map((f) => f.patternName))),
    }));

  const builtinSecurity = report.immune.activeAntibodies.filter((a) => a.source === 'builtin').length;
  const learnedSecurity = report.immune.activeAntibodies.filter((a) => a.source === 'learned').length;

  return {
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    mode: report.mode,
    healthScore: report.summary.healthScore,
    immunityScore: report.immune.immunityScore,
    riskDistribution: {
      safe: report.immune.safeCount,
      caution: report.immune.cautionCount,
      quarantine: report.immune.quarantineCount,
      totalSkills: report.summary.skillCount,
    },
    interceptions: {
      blockedTraces: Math.max(0, Number(input.blockedTraceCount ?? 0)),
      quarantineTotal: quarantineQueue.length,
      quarantinePending: quarantineQueue.filter((q) => q.status === 'pending').length,
      quarantineApproved: quarantineQueue.filter((q) => q.status === 'approved').length,
      quarantineRejected: quarantineQueue.filter((q) => q.status === 'rejected').length,
      quarantineImmunized: quarantineQueue.filter((q) => q.status === 'immunized').length,
    },
    antibodies: {
      builtinSecurity,
      learnedSecurity,
      activePitfallCount: report.immune.agentImmuneBridge.activePitfallCount,
      totalPitfallHits: report.immune.agentImmuneBridge.totalHits,
    },
    secrets: {
      totalRedactedHits: affectedServers.reduce((s, item) => s + item.count, 0),
      affectedServers,
    },
    schema: {
      checkedTools: input.schemaReport?.checkedTools ?? 0,
      valid: input.schemaReport?.valid ?? true,
      errorCount: input.schemaReport?.errorCount ?? 0,
      warningCount: input.schemaReport?.warningCount ?? 0,
      infoCount: input.schemaReport?.infoCount ?? 0,
      complianceScore: input.schemaReport?.complianceScore ?? 100,
      issues: input.schemaReport?.issues ?? [],
    },
    topFindings: report.immune.findings.slice(0, 20),
  };
}

/**
 * Generates a crisp Markdown security audit report suitable for PR reviews, CI logs, or issue attachments.
 */
export function buildSecurityAuditMarkdown(input: SecurityAuditInput): string {
  const d = buildSecurityAuditData(input);
  const lines: string[] = [
    '# SkillDeck Security Audit Report',
    '',
    `> Generated: \`${d.generatedAt}\` · Mode: \`${d.mode}\` · Health: **${d.healthScore}/100** · Immunity: **${d.immunityScore}/100** · Schema Compliance: **${d.schema.complianceScore}/100**`,
    '',
    '## 1. Skills Risk Distribution',
    '',
    '| Verdict | Count | Share |',
    '| --- | ---: | ---: |',
  ];

  const total = Math.max(1, d.riskDistribution.totalSkills);
  const pct = (n: number) => `${((n / total) * 100).toFixed(1)}%`;
  lines.push(`| Safe | ${d.riskDistribution.safe} | ${pct(d.riskDistribution.safe)} |`);
  lines.push(`| Caution | ${d.riskDistribution.caution} | ${pct(d.riskDistribution.caution)} |`);
  lines.push(`| Quarantine | ${d.riskDistribution.quarantine} | ${pct(d.riskDistribution.quarantine)} |`);

  lines.push(
    '',
    '## 2. Immune Interceptions & Quarantine Queue',
    '',
    `- **Blocked / Quarantined Runtime Calls:** ${d.interceptions.blockedTraces}`,
    `- **Quarantine Queue:** ${d.interceptions.quarantineTotal} total (` +
      `pending: ${d.interceptions.quarantinePending}, approved: ${d.interceptions.quarantineApproved}, ` +
      `rejected: ${d.interceptions.quarantineRejected}, immunized: ${d.interceptions.quarantineImmunized})`,
    `- **Antibodies Active:** ${d.antibodies.builtinSecurity} builtin + ${d.antibodies.learnedSecurity} learned security rules, ` +
      `${d.antibodies.activePitfallCount} pitfall antibodies (${d.antibodies.totalPitfallHits} total recalls)`,
    '',
    '## 3. Redacted Secret Hits',
    '',
    `Total redacted secret findings across MCP configs: **${d.secrets.totalRedactedHits}**`,
    '',
  );

  if (d.secrets.affectedServers.length > 0) {
    lines.push('| MCP Server | Platform | Hits | Pattern Types |');
    lines.push('| --- | --- | ---: | --- |');
    for (const srv of d.secrets.affectedServers) {
      lines.push(`| \`${srv.name}\` | \`${srv.platform}\` | ${srv.count} | ${srv.patterns.join(', ')} |`);
    }
  } else {
    lines.push('_No hardcoded secret leaks detected in MCP configurations._');
  }

  lines.push(
    '',
    '## 4. MCP Tool Schema Compliance',
    '',
    `Checked **${d.schema.checkedTools}** tool(s) · Status: **${d.schema.valid ? 'COMPLIANT' : 'NON-COMPLIANT'}** · ` +
      `Errors: **${d.schema.errorCount}** · Warnings: **${d.schema.warningCount}** · Info: **${d.schema.infoCount}**`,
    '',
  );

  if (d.schema.issues.length > 0) {
    lines.push('| Severity | Code | Tool | Parameter | Finding |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const issue of d.schema.issues.slice(0, 30)) {
      lines.push(
        `| \`${issue.severity.toUpperCase()}\` | \`${issue.code}\` | \`${issue.toolName}\` | \`${issue.parameter ?? '-'}\` | ${issue.message.replaceAll('|', '\\|')} |`,
      );
    }
  } else {
    lines.push('_All checked MCP tool schemas passed compliance checks._');
  }

  lines.push('', '## 5. Static Security Findings (Top 20)', '');
  if (d.topFindings.length > 0) {
    lines.push('| Severity | Rule | Target | Finding |');
    lines.push('| --- | --- | --- | --- |');
    for (const f of d.topFindings) {
      lines.push(`| \`${f.severity.toUpperCase()}\` | \`${f.ruleId}\` | \`${f.targetName}\` | ${f.title.replaceAll('|', '\\|')} |`);
    }
  } else {
    lines.push('_Zero static security findings detected across scanned skills._');
  }

  lines.push('', '_Generated locally by SkillDeck v0.5.0 (zero external CDNs, local-first)._');
  return `${lines.join('\n')}\n`;
}

/**
 * Generates a self-contained, zero-CDN HTML security audit report with inline SVG charts.
 */
export function buildSecurityAuditHtml(input: SecurityAuditInput): string {
  const d = buildSecurityAuditData(input);
  const total = Math.max(1, d.riskDistribution.totalSkills);
  const safeW = Math.round((d.riskDistribution.safe / total) * 420);
  const cautionW = Math.round((d.riskDistribution.caution / total) * 420);
  const quarantineW = Math.max(0, 420 - safeW - cautionW);

  const secretRows = d.secrets.affectedServers.length > 0
    ? d.secrets.affectedServers
        .map(
          (s) =>
            `<tr><td><code>${escapeHtml(s.name)}</code></td><td>${escapeHtml(s.platform)}</td><td class="num">${s.count}</td><td>${escapeHtml(s.patterns.join(', '))}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="empty">No secret leaks detected in MCP configurations.</td></tr>';

  const schemaRows = d.schema.issues.length > 0
    ? d.schema.issues
        .slice(0, 40)
        .map(
          (i) =>
            `<tr><td><span class="badge sev-${escapeHtml(i.severity)}">${escapeHtml(i.severity.toUpperCase())}</span></td><td><code>${escapeHtml(i.code)}</code></td><td><code>${escapeHtml(i.toolName)}</code></td><td><code>${escapeHtml(i.parameter ?? '-')}</code></td><td>${escapeHtml(i.message)}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="empty">All checked MCP tool schemas passed compliance checks.</td></tr>';

  const findingRows = d.topFindings.length > 0
    ? d.topFindings
        .map(
          (f) =>
            `<tr><td><span class="badge sev-${escapeHtml(f.severity)}">${escapeHtml(f.severity.toUpperCase())}</span></td><td><code>${escapeHtml(f.ruleId)}</code></td><td><code>${escapeHtml(f.targetName)}</code></td><td>${escapeHtml(f.title)}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="empty">Zero static security findings detected.</td></tr>';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
  <title>SkillDeck Security Audit Report</title>
  <style>
    :root { --bg: #0f1115; --card: #161922; --line: #272c3a; --ink: #e8ecf4; --mute: #8e98ad; --ok: #4ec48b; --warn: #e0a94c; --err: #e56b6f; --info: #6ea8fe; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); line-height: 1.45; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 28px 24px 48px; }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; border-bottom: 1px solid var(--line); padding-bottom: 14px; margin-bottom: 20px; }
    h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; }
    h2 { margin: 22px 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--mute); }
    .meta { color: var(--mute); font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
    .card { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 14px; }
    .k { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--mute); }
    .v { font-size: 22px; font-weight: 600; font-family: ui-monospace, Menlo, monospace; margin-top: 4px; }
    .ok { color: var(--ok); } .warn { color: var(--warn); } .err { color: var(--err); }
    .chart-box { background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 16px; }
    table { width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--line); border-radius: 6px; overflow: hidden; font-size: 13px; }
    th, td { text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--mute); background: #12151d; }
    tr:last-child td { border-bottom: none; }
    .num { text-align: right; font-family: ui-monospace, Menlo, monospace; }
    .empty { color: var(--mute); text-align: center; padding: 18px; }
    code { font-family: ui-monospace, Menlo, monospace; font-size: 12px; background: #10131a; border: 1px solid var(--line); border-radius: 3px; padding: 1px 5px; }
    .badge { font-family: ui-monospace, Menlo, monospace; font-size: 10px; padding: 2px 6px; border-radius: 3px; border: 1px solid var(--line); }
    .sev-error, .sev-critical, .sev-high { color: var(--err); border-color: rgba(229,107,111,0.4); }
    .sev-warning, .sev-medium { color: var(--warn); border-color: rgba(224,169,76,0.4); }
    .sev-info, .sev-low { color: var(--info); border-color: rgba(110,168,254,0.4); }
    footer { margin-top: 28px; padding-top: 12px; border-top: 1px solid var(--line); font-size: 12px; color: var(--mute); font-family: ui-monospace, Menlo, monospace; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>SkillDeck Security Audit Report</h1>
      <div class="meta">${escapeHtml(d.generatedAt)} · mode: ${escapeHtml(d.mode)} · <a href="./skilldeck.sarif.json" style="color:var(--info)">SARIF 2.1.0</a> · <a href="./skilldeck.junit.xml" style="color:var(--warn)">JUnit XML</a> · <a href="./audit-report.md" style="color:var(--ok)">Markdown</a> · <a href="./demo.sdpack" style="color:var(--mute)">.sdpack</a></div>
    </header>

    <div class="grid">
      <div class="card"><div class="k">Workspace Health</div><div class="v ${d.healthScore >= 80 ? 'ok' : d.healthScore >= 55 ? 'warn' : 'err'}">${d.healthScore}/100</div></div>
      <div class="card"><div class="k">Immunity Score</div><div class="v ${d.immunityScore >= 80 ? 'ok' : d.immunityScore >= 55 ? 'warn' : 'err'}">${d.immunityScore}/100</div></div>
      <div class="card"><div class="k">Schema Compliance</div><div class="v ${d.schema.valid ? 'ok' : 'err'}">${d.schema.complianceScore}/100</div></div>
      <div class="card"><div class="k">Blocked Calls</div><div class="v">${d.interceptions.blockedTraces}</div></div>
      <div class="card"><div class="k">Quarantine Queue</div><div class="v ${d.interceptions.quarantinePending > 0 ? 'warn' : 'ok'}">${d.interceptions.quarantineTotal} (${d.interceptions.quarantinePending} pending)</div></div>
      <div class="card"><div class="k">Redacted Secrets</div><div class="v ${d.secrets.totalRedactedHits > 0 ? 'warn' : 'ok'}">${d.secrets.totalRedactedHits}</div></div>
    </div>

    <h2>Skills Risk Distribution (${d.riskDistribution.totalSkills} skills)</h2>
    <div class="chart-box">
      <svg viewBox="0 0 460 56" width="100%" height="56" role="img" aria-label="Skills risk distribution">
        <rect x="20" y="10" width="${safeW}" height="20" rx="2" fill="#4ec48b" />
        <rect x="${20 + safeW}" y="10" width="${cautionW}" height="20" fill="#e0a94c" />
        <rect x="${20 + safeW + cautionW}" y="10" width="${quarantineW}" height="20" rx="2" fill="#e56b6f" />
        <text x="20" y="48" fill="#4ec48b" font-family="monospace" font-size="11">Safe: ${d.riskDistribution.safe}</text>
        <text x="160" y="48" fill="#e0a94c" font-family="monospace" font-size="11">Caution: ${d.riskDistribution.caution}</text>
        <text x="310" y="48" fill="#e56b6f" font-family="monospace" font-size="11">Quarantine: ${d.riskDistribution.quarantine}</text>
      </svg>
    </div>

    <h2>Redacted Secret Hits (MCP Configs)</h2>
    <table>
      <thead><tr><th>Server</th><th>Platform</th><th class="num">Hits</th><th>Patterns</th></tr></thead>
      <tbody>${secretRows}</tbody>
    </table>

    <h2>MCP Tool Schema Compliance (${d.schema.checkedTools} tools)</h2>
    <table>
      <thead><tr><th>Severity</th><th>Code</th><th>Tool</th><th>Parameter</th><th>Message</th></tr></thead>
      <tbody>${schemaRows}</tbody>
    </table>

    <h2>Static Security Findings</h2>
    <table>
      <thead><tr><th>Severity</th><th>Rule</th><th>Target</th><th>Finding</th></tr></thead>
      <tbody>${findingRows}</tbody>
    </table>

    <footer>Generated locally by SkillDeck v0.5.0 · zero external CDNs · ${d.antibodies.builtinSecurity} builtin + ${d.antibodies.learnedSecurity} learned antibodies · ${d.antibodies.activePitfallCount} pitfall antibodies</footer>
  </div>
</body>
</html>
`;
}
