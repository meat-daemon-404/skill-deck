import type { ImmuneVerdict, WorkspaceReport } from './types.js';

export interface PolicyDiffOptions {
  failOnWarning?: boolean;
  maxTokenDelta?: number;
}

export interface PolicyRegression {
  severity: 'error' | 'warning';
  code:
    | 'POLICY-HEALTH-DROP'
    | 'POLICY-IMMUNITY-DROP'
    | 'POLICY-NEW-QUARANTINE'
    | 'POLICY-VERDICT-DEGRADED'
    | 'POLICY-NEW-FINDING'
    | 'POLICY-NEW-SECRET'
    | 'POLICY-TOKEN-BUDGET-SPIKE'
    | 'POLICY-NEW-ERROR';
  message: string;
}

export interface NormalizedPolicySnapshot {
  healthScore: number;
  immunityScore: number;
  alwaysOnTokens: number;
  errorCount: number;
  warningCount: number;
  highConflictCount: number;
  quarantineSkillCount: number;
  secretFindingCount: number;
  activePitfallCount: number;
  skills: Map<string, { verdict: ImmuneVerdict; riskScore: number }>;
  mcpServers: Map<string, { secretCount: number; disabled: boolean }>;
  findings: Map<string, { ruleId: string; targetName: string; severity: string; title: string }>;
  antibodies: Set<string>;
}

export interface PolicyDiffReport {
  schema: 'skilldeck.policy-diff.v1';
  gatePassed: boolean;
  scoreDeltas: {
    healthScore: number;
    immunityScore: number;
    alwaysOnTokens: number;
    skillCount: number;
    mcpCount: number;
    errorCount: number;
    warningCount: number;
    highConflictCount: number;
    quarantineSkillCount: number;
    secretFindingCount: number;
    activePitfallCount: number;
  };
  skills: {
    added: string[];
    removed: string[];
    verdictChanged: Array<{ name: string; from: ImmuneVerdict; to: ImmuneVerdict }>;
  };
  mcpServers: {
    added: string[];
    removed: string[];
    secretCountChanged: Array<{ name: string; from: number; to: number; delta: number }>;
  };
  findings: {
    added: Array<{ ruleId: string; targetName: string; severity: string; title: string }>;
    removed: Array<{ ruleId: string; targetName: string; severity: string; title: string }>;
  };
  antibodies: {
    added: string[];
    removed: string[];
  };
  regressions: PolicyRegression[];
  improvements: string[];
}

const VERDICT_RANK: Record<ImmuneVerdict, number> = {
  safe: 0,
  caution: 1,
  quarantine: 2,
};

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid policy snapshot (${label}): expected a JSON object.`);
  }
  return value as Record<string, unknown>;
}

export function extractPolicySnapshot(rawInput: unknown, label = 'input'): NormalizedPolicySnapshot {
  const obj = asObject(rawInput, label);
  const summary = (obj.summary && typeof obj.summary === 'object' ? obj.summary : {}) as Record<string, unknown>;
  const budget = (obj.budget && typeof obj.budget === 'object' ? obj.budget : {}) as Record<string, unknown>;
  const immune = (obj.immune && typeof obj.immune === 'object' ? obj.immune : {}) as Record<string, unknown>;
  const bridge = (immune.agentImmuneBridge && typeof immune.agentImmuneBridge === 'object'
    ? immune.agentImmuneBridge
    : {}) as Record<string, unknown>;

  const skills = new Map<string, { verdict: ImmuneVerdict; riskScore: number }>();
  if (Array.isArray(immune.skillReports)) {
    for (const sr of immune.skillReports) {
      if (!sr || typeof sr !== 'object') continue;
      const rec = sr as Record<string, unknown>;
      const name = String(rec.skillName ?? rec.name ?? '');
      if (!name) continue;
      const verdict = (rec.verdict === 'quarantine' || rec.verdict === 'caution' ? rec.verdict : 'safe') as ImmuneVerdict;
      skills.set(name, { verdict, riskScore: Number(rec.riskScore ?? 0) });
    }
  } else if (Array.isArray(obj.skills)) {
    for (const sk of obj.skills) {
      if (!sk || typeof sk !== 'object') continue;
      const rec = sk as Record<string, unknown>;
      const name = String(rec.name ?? '');
      if (!name) continue;
      const verdict = (rec.verdict === 'quarantine' || rec.verdict === 'caution' ? rec.verdict : 'safe') as ImmuneVerdict;
      skills.set(name, { verdict, riskScore: Number(rec.riskScore ?? 0) });
    }
  }

  const mcpServers = new Map<string, { secretCount: number; disabled: boolean }>();
  if (Array.isArray(obj.mcpServers)) {
    for (const m of obj.mcpServers) {
      if (!m || typeof m !== 'object') continue;
      const rec = m as Record<string, unknown>;
      const name = String(rec.name ?? '');
      if (!name) continue;
      const secretCount = Array.isArray(rec.secretFindings)
        ? rec.secretFindings.length
        : Number(rec.secretCount ?? 0);
      mcpServers.set(name, { secretCount, disabled: Boolean(rec.disabled) });
    }
  }

  const findings = new Map<string, { ruleId: string; targetName: string; severity: string; title: string }>();
  if (Array.isArray(immune.findings)) {
    for (const f of immune.findings) {
      if (!f || typeof f !== 'object') continue;
      const rec = f as Record<string, unknown>;
      const ruleId = String(rec.ruleId ?? 'UNKNOWN');
      const targetName = String(rec.targetName ?? 'unknown');
      const key = `${ruleId}::${targetName}`;
      findings.set(key, {
        ruleId,
        targetName,
        severity: String(rec.severity ?? 'warning'),
        title: String(rec.title ?? ''),
      });
    }
  }

  const antibodies = new Set<string>();
  if (Array.isArray(immune.activeAntibodies)) {
    for (const ab of immune.activeAntibodies) {
      if (ab && typeof ab === 'object') {
        const id = String((ab as Record<string, unknown>).id ?? (ab as Record<string, unknown>).ruleId ?? '');
        if (id) antibodies.add(`sec:${id}`);
      }
    }
  }
  if (Array.isArray(bridge.pitfallAntibodies)) {
    for (const pb of bridge.pitfallAntibodies) {
      if (pb && typeof pb === 'object') {
        const key = String((pb as Record<string, unknown>).id ?? (pb as Record<string, unknown>).trigger_pattern ?? '');
        if (key) antibodies.add(`pitfall:${key}`);
      }
    }
  }

  const inferredQuarantine = Array.from(skills.values()).filter((s) => s.verdict === 'quarantine').length;
  const inferredSecrets = Array.from(mcpServers.values()).reduce((s, m) => s + m.secretCount, 0);

  return {
    healthScore: Number(summary.healthScore ?? 100),
    immunityScore: Number(summary.immunityScore ?? immune.immunityScore ?? 100),
    alwaysOnTokens: Number(budget.totalAlwaysOnTokens ?? summary.alwaysOnTokens ?? 0),
    errorCount: Number(summary.errorCount ?? 0),
    warningCount: Number(summary.warningCount ?? 0),
    highConflictCount: Number(summary.highConflictCount ?? 0),
    quarantineSkillCount: Number(summary.quarantineSkillCount ?? immune.quarantineCount ?? inferredQuarantine),
    secretFindingCount: Number(summary.secretFindingCount ?? inferredSecrets),
    activePitfallCount: Number(bridge.activePitfallCount ?? 0),
    skills,
    mcpServers,
    findings,
    antibodies,
  };
}

/**
 * Computes a deterministic policy & security posture diff between two SkillDeck scan reports.
 */
export function diffPolicySnapshots(
  baselineInput: WorkspaceReport | Record<string, unknown>,
  candidateInput: WorkspaceReport | Record<string, unknown>,
  options: PolicyDiffOptions = {},
): PolicyDiffReport {
  const base = extractPolicySnapshot(baselineInput, 'baseline');
  const next = extractPolicySnapshot(candidateInput, 'candidate');

  const scoreDeltas = {
    healthScore: Number((next.healthScore - base.healthScore).toFixed(2)),
    immunityScore: Number((next.immunityScore - base.immunityScore).toFixed(2)),
    alwaysOnTokens: next.alwaysOnTokens - base.alwaysOnTokens,
    skillCount: next.skills.size - base.skills.size,
    mcpCount: next.mcpServers.size - base.mcpServers.size,
    errorCount: next.errorCount - base.errorCount,
    warningCount: next.warningCount - base.warningCount,
    highConflictCount: next.highConflictCount - base.highConflictCount,
    quarantineSkillCount: next.quarantineSkillCount - base.quarantineSkillCount,
    secretFindingCount: next.secretFindingCount - base.secretFindingCount,
    activePitfallCount: next.activePitfallCount - base.activePitfallCount,
  };

  const addedSkills: string[] = [];
  const removedSkills: string[] = [];
  const verdictChanged: Array<{ name: string; from: ImmuneVerdict; to: ImmuneVerdict }> = [];
  const regressions: PolicyRegression[] = [];
  const improvements: string[] = [];

  for (const [name, cur] of next.skills.entries()) {
    const prev = base.skills.get(name);
    if (!prev) {
      addedSkills.push(name);
      if (cur.verdict === 'quarantine') {
        regressions.push({
          severity: 'error',
          code: 'POLICY-NEW-QUARANTINE',
          message: `New skill "${name}" entered with QUARANTINE verdict.`,
        });
      }
      continue;
    }
    if (prev.verdict !== cur.verdict) {
      verdictChanged.push({ name, from: prev.verdict, to: cur.verdict });
      if (VERDICT_RANK[cur.verdict] > VERDICT_RANK[prev.verdict]) {
        regressions.push({
          severity: cur.verdict === 'quarantine' ? 'error' : 'warning',
          code: 'POLICY-VERDICT-DEGRADED',
          message: `Skill "${name}" verdict degraded: ${prev.verdict} -> ${cur.verdict}.`,
        });
      } else {
        improvements.push(`Skill "${name}" verdict improved: ${prev.verdict} -> ${cur.verdict}.`);
      }
    }
  }
  for (const name of base.skills.keys()) {
    if (!next.skills.has(name)) removedSkills.push(name);
  }

  const addedMcps: string[] = [];
  const removedMcps: string[] = [];
  const secretCountChanged: Array<{ name: string; from: number; to: number; delta: number }> = [];
  for (const [name, cur] of next.mcpServers.entries()) {
    const prev = base.mcpServers.get(name);
    if (!prev) {
      addedMcps.push(name);
      if (cur.secretCount > 0) {
        regressions.push({
          severity: 'error',
          code: 'POLICY-NEW-SECRET',
          message: `New MCP server "${name}" contains ${cur.secretCount} hardcoded secret finding(s).`,
        });
      }
      continue;
    }
    if (prev.secretCount !== cur.secretCount) {
      const delta = cur.secretCount - prev.secretCount;
      secretCountChanged.push({ name, from: prev.secretCount, to: cur.secretCount, delta });
      if (delta > 0) {
        regressions.push({
          severity: 'error',
          code: 'POLICY-NEW-SECRET',
          message: `MCP server "${name}" gained ${delta} new secret finding(s) (${prev.secretCount} -> ${cur.secretCount}).`,
        });
      } else {
        improvements.push(`MCP server "${name}" reduced secret findings (${prev.secretCount} -> ${cur.secretCount}).`);
      }
    }
  }
  for (const name of base.mcpServers.keys()) {
    if (!next.mcpServers.has(name)) removedMcps.push(name);
  }

  const addedFindings: PolicyDiffReport['findings']['added'] = [];
  const removedFindings: PolicyDiffReport['findings']['removed'] = [];
  for (const [key, f] of next.findings.entries()) {
    if (!base.findings.has(key)) {
      addedFindings.push(f);
      const isErr = f.severity === 'critical' || f.severity === 'high';
      regressions.push({
        severity: isErr ? 'error' : 'warning',
        code: 'POLICY-NEW-FINDING',
        message: `New ${f.severity.toUpperCase()} finding ${f.ruleId} on "${f.targetName}"${f.title ? `: ${f.title}` : ''}.`,
      });
    }
  }
  for (const [key, f] of base.findings.entries()) {
    if (!next.findings.has(key)) {
      removedFindings.push(f);
      improvements.push(`Resolved finding ${f.ruleId} on "${f.targetName}".`);
    }
  }

  const addedAntibodies = Array.from(next.antibodies).filter((a) => !base.antibodies.has(a)).sort();
  const removedAntibodies = Array.from(base.antibodies).filter((a) => !next.antibodies.has(a)).sort();

  if (scoreDeltas.healthScore < 0) {
    regressions.push({
      severity: 'warning',
      code: 'POLICY-HEALTH-DROP',
      message: `Workspace health score dropped by ${Math.abs(scoreDeltas.healthScore)} (${base.healthScore} -> ${next.healthScore}).`,
    });
  } else if (scoreDeltas.healthScore > 0) {
    improvements.push(`Workspace health score improved (+${scoreDeltas.healthScore}).`);
  }

  if (scoreDeltas.immunityScore < 0) {
    regressions.push({
      severity: 'error',
      code: 'POLICY-IMMUNITY-DROP',
      message: `Immunity score dropped by ${Math.abs(scoreDeltas.immunityScore)} (${base.immunityScore} -> ${next.immunityScore}).`,
    });
  } else if (scoreDeltas.immunityScore > 0) {
    improvements.push(`Immunity score improved (+${scoreDeltas.immunityScore}).`);
  }

  if (scoreDeltas.errorCount > 0) {
    regressions.push({
      severity: 'error',
      code: 'POLICY-NEW-ERROR',
      message: `Lint errors increased by ${scoreDeltas.errorCount} (${base.errorCount} -> ${next.errorCount}).`,
    });
  }

  if (options.maxTokenDelta !== undefined && scoreDeltas.alwaysOnTokens > options.maxTokenDelta) {
    regressions.push({
      severity: 'error',
      code: 'POLICY-TOKEN-BUDGET-SPIKE',
      message: `Always-on tokens increased by +${scoreDeltas.alwaysOnTokens} (limit: +${options.maxTokenDelta}).`,
    });
  }

  const hasError = regressions.some((r) => r.severity === 'error');
  const hasWarn = regressions.some((r) => r.severity === 'warning');
  const gatePassed = !hasError && (!options.failOnWarning || !hasWarn);

  return {
    schema: 'skilldeck.policy-diff.v1',
    gatePassed,
    scoreDeltas,
    skills: {
      added: addedSkills.sort(),
      removed: removedSkills.sort(),
      verdictChanged: verdictChanged.sort((a, b) => a.name.localeCompare(b.name)),
    },
    mcpServers: {
      added: addedMcps.sort(),
      removed: removedMcps.sort(),
      secretCountChanged: secretCountChanged.sort((a, b) => a.name.localeCompare(b.name)),
    },
    findings: {
      added: addedFindings,
      removed: removedFindings,
    },
    antibodies: {
      added: addedAntibodies,
      removed: removedAntibodies,
    },
    regressions,
    improvements,
  };
}

function fmtDelta(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

export function formatPolicyDiffMarkdown(diff: PolicyDiffReport): string {
  const d = diff.scoreDeltas;
  const lines = [
    '# SkillDeck Policy Diff Report',
    '',
    `- **Gate**: **${diff.gatePassed ? 'PASS' : 'FAIL'}**`,
    `- **Health**: \`${fmtDelta(d.healthScore)}\` | **Immunity**: \`${fmtDelta(d.immunityScore)}\` | **Always-On Tokens**: \`${fmtDelta(d.alwaysOnTokens)}\``,
    `- **Quarantine**: \`${fmtDelta(d.quarantineSkillCount)}\` | **Secrets**: \`${fmtDelta(d.secretFindingCount)}\` | **Lint Errors**: \`${fmtDelta(d.errorCount)}\``,
    `- **Skills**: +${diff.skills.added.length} / -${diff.skills.removed.length} | **MCPs**: +${diff.mcpServers.added.length} / -${diff.mcpServers.removed.length} | **Antibodies**: +${diff.antibodies.added.length} / -${diff.antibodies.removed.length}`,
    '',
    '## Regressions',
    '',
  ];
  if (diff.regressions.length > 0) {
    for (const r of diff.regressions) {
      lines.push(`- **[${r.severity.toUpperCase()}]** \`${r.code}\` — ${r.message}`);
    }
  } else {
    lines.push('_Zero regressions detected._');
  }

  lines.push('', '## Improvements', '');
  if (diff.improvements.length > 0) {
    for (const imp of diff.improvements) {
      lines.push(`- ${imp}`);
    }
  } else {
    lines.push('_No measurable improvements._');
  }
  return `${lines.join('\n')}\n`;
}
