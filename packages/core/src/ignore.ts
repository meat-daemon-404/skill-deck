import fs from 'node:fs';
import path from 'node:path';
import type { SchemaValidationReport } from './schema-validator.js';
type SchemaIssueItem = SchemaValidationReport['issues'][number];
import type { ImmuneFinding, LintIssue, WorkspaceReport } from './types.js';

export type IgnoreDiagnosticCode =
  | 'IGNORE-SYNTAX-ERROR'
  | 'IGNORE-MISSING-REASON'
  | 'IGNORE-INVALID-EXPIRES'
  | 'IGNORE-INVALID-PATH'
  | 'IGNORE-NO-EXPIRES'
  | 'IGNORE-EXPIRED'
  | 'IGNORE-EXPIRING-SOON'
  | 'IGNORE-IO-ERROR';

export interface IgnoreDiagnostic {
  line: number;
  code: IgnoreDiagnosticCode;
  severity: 'error' | 'warning';
  message: string;
  raw?: string;
}

export interface IgnoreRule {
  line: number;
  ruleId: string;
  path?: string;
  target?: string;
  reason: string;
  expires?: string;
  author?: string;
  active: boolean;
  expired: boolean;
  stale: boolean;
  daysUntilExpiry: number | null;
  raw: string;
}

export interface ParsedIgnoreFile {
  sourcePath: string | null;
  evaluatedAt: string;
  todayUtc: string;
  staleWarningDays: number;
  rules: IgnoreRule[];
  diagnostics: IgnoreDiagnostic[];
}

export interface SuppressedFindingRecord {
  source: 'lint' | 'agent-immune' | 'schema-validator';
  ruleId: string;
  severity: string;
  targetName: string;
  filePath: string;
  message: string;
  suppressionLine: number;
  suppressionRuleId: string;
  reason: string;
  expires?: string;
  author?: string;
  stale: boolean;
}

export interface IgnoreAuditTrail {
  sourcePath: string | null;
  evaluatedAt: string;
  rulesTotal: number;
  rulesActive: number;
  rulesExpired: number;
  rulesStale: number;
  suppressedCount: number;
  suppressedLintCount: number;
  suppressedImmuneCount: number;
  suppressedSchemaCount: number;
  suppressedFindings: SuppressedFindingRecord[];
  diagnostics: IgnoreDiagnostic[];
  unusedRuleCount: number;
  unusedRules: Array<{ line: number; ruleId: string; path?: string; expires?: string }>;
}

export interface ApplyIgnoreInput {
  report: WorkspaceReport;
  schemaReport?: SchemaValidationReport;
  ignore: ParsedIgnoreFile;
}

export interface IgnoreEvaluationResult {
  filteredReport: WorkspaceReport;
  filteredSchemaReport?: SchemaValidationReport;
  auditTrail: IgnoreAuditTrail;
}

const KNOWN_KEYS = new Set(['path', 'target', 'reason', 'expires', 'author']);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function toUtcDateString(value?: Date | string): string {
  if (typeof value === 'string' && DATE_RE.test(value.trim())) {
    return value.trim();
  }
  const d = value instanceof Date ? value : value ? new Date(value) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  return safe.toISOString().slice(0, 10);
}

function parseCalendarDateUtc(dateStr: string): number | null {
  const m = DATE_RE.exec(dateStr);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

function normalizePosixPath(value: string | undefined): string {
  if (!value) return '';
  const posix = value.trim().replace(/\\/g, '/').replace(/^file:\/\/\/?/i, '');
  const withoutDrive = posix.replace(/^[A-Za-z]:\//, '');
  return withoutDrive.replace(/^\/+/, '').replace(/^\.\//, '');
}

/**
 * Compiles a safe POSIX glob pattern (wildcards, recursive segments, single-char) to a RegExp without ReDoS risk.
 */
export function globToRegExp(glob: string): RegExp {
  const normalized = normalizePosixPath(glob);
  let pattern = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          pattern += '(?:.*/)?';
          i += 3;
        } else {
          pattern += '.*';
          i += 2;
        }
      } else {
        pattern += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      pattern += '[^/]';
      i += 1;
    } else {
      pattern += '.+^${}()|[]\\'.includes(ch) ? `\\${ch}` : ch;
      i += 1;
    }
  }
  pattern += '$';
  return new RegExp(pattern, 'i');
}

function matchesRuleId(pattern: string, actual: string): boolean {
  const p = pattern.trim();
  const a = actual.trim();
  if (!p || !a) return false;
  if (p === '*') return true;
  if (p.includes('*') || p.includes('?')) {
    return globToRegExp(p).test(a);
  }
  return p.toLowerCase() === a.toLowerCase();
}

function matchesPathGlob(pattern: string, filePath: string): boolean {
  const normFile = normalizePosixPath(filePath);
  if (!normFile) return false;
  const re = globToRegExp(pattern);
  if (re.test(normFile)) return true;
  // Also allow matching relative suffixes inside absolute workspace paths (e.g. examples/demo-workspace/...)
  const parts = normFile.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    if (re.test(parts.slice(i).join('/'))) {
      return true;
    }
  }
  return false;
}

function matchesTarget(pattern: string, targetName: string): boolean {
  if (!targetName) return false;
  return globToRegExp(pattern).test(targetName);
}

/**
 * Strips an unquoted trailing `# comment` without touching `#` inside quotes.
 */
function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i).trim();
    }
  }
  return line.trim();
}

function tokenizeLine(raw: string): string[] | null {
  const tokens: string[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i]!)) i += 1;
    if (i >= raw.length) break;
    let tok = '';
    let quote: '"' | "'" | null = null;
    while (i < raw.length) {
      const ch = raw[i]!;
      if (quote) {
        if (ch === '\\' && i + 1 < raw.length) {
          tok += raw[i + 1]!;
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
          i += 1;
          continue;
        }
        tok += ch;
        i += 1;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        i += 1;
      } else if (/\s/.test(ch)) {
        break;
      } else {
        tok += ch;
        i += 1;
      }
    }
    if (quote) return null;
    tokens.push(tok);
  }
  return tokens;
}

function splitKeyValue(token: string): { key: string; value: string } | null {
  const eqIdx = token.indexOf('=');
  const colonIdx = token.indexOf(':');
  let sep = -1;
  if (eqIdx > 0 && colonIdx > 0) sep = Math.min(eqIdx, colonIdx);
  else if (eqIdx > 0) sep = eqIdx;
  else if (colonIdx > 0) sep = colonIdx;
  if (sep <= 0) return null;
  const key = token.slice(0, sep).trim().toLowerCase();
  if (!KNOWN_KEYS.has(key)) return null;
  return { key, value: token.slice(sep + 1).trim() };
}

function hasPathTraversal(glob: string): boolean {
  const segments = glob.replace(/\\/g, '/').split('/');
  return segments.some((s) => s === '..');
}

/**
 * Parses a `.skilldeckignore` suppression file with required `reason`,
 * path/target globs, and `expires: YYYY-MM-DD` expiry/staleness checks.
 */
export function parseSkilldeckIgnore(
  content: string,
  options: { sourcePath?: string | null; now?: Date | string; staleWarningDays?: number } = {},
): ParsedIgnoreFile {
  const staleWarningDays =
    typeof options.staleWarningDays === 'number' && options.staleWarningDays >= 0
      ? options.staleWarningDays
      : 14;
  const nowDate = options.now ? new Date(options.now) : new Date();
  const evaluatedAt = Number.isNaN(nowDate.getTime()) ? new Date().toISOString() : nowDate.toISOString();
  const todayUtc = toUtcDateString(options.now);
  const todayMs = parseCalendarDateUtc(todayUtc)!;

  const rules: IgnoreRule[] = [];
  const diagnostics: IgnoreDiagnostic[] = [];
  const lines = String(content ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const rawLine = lines[idx]!;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const cleaned = stripInlineComment(trimmed);
    if (!cleaned) continue;

    const tokens = tokenizeLine(cleaned);
    if (!tokens || tokens.length === 0) {
      diagnostics.push({
        line: lineNo,
        code: 'IGNORE-SYNTAX-ERROR',
        severity: 'error',
        message: 'Unclosed quote or malformed suppression entry.',
        raw: rawLine,
      });
      continue;
    }

    const ruleId = tokens[0]!.trim();
    if (!ruleId || splitKeyValue(ruleId)) {
      diagnostics.push({
        line: lineNo,
        code: 'IGNORE-SYNTAX-ERROR',
        severity: 'error',
        message: 'Suppression line must start with a rule ID (e.g. SD007, IMM006, or *).',
        raw: rawLine,
      });
      continue;
    }

    const fields: Record<string, string> = {};
    let syntaxFailed = false;
    let activeKey: string | null = null;

    for (let t = 1; t < tokens.length; t += 1) {
      const tok = tokens[t]!;
      const kv = splitKeyValue(tok);
      if (kv) {
        fields[kv.key] = kv.value;
        activeKey = kv.key;
      } else if (activeKey === 'reason') {
        // Allow unquoted multi-word reason clauses until the next metadata key
        fields.reason = fields.reason ? `${fields.reason} ${tok}` : tok;
      } else {
        diagnostics.push({
          line: lineNo,
          code: 'IGNORE-SYNTAX-ERROR',
          severity: 'error',
          message: `Unexpected token "${tok}". Expected path=, target=, reason=, expires=, or author=.`,
          raw: rawLine,
        });
        syntaxFailed = true;
        break;
      }
    }

    if (syntaxFailed) continue;

    const reason = (fields.reason ?? '').trim();
    const pathGlob = fields.path ? normalizePosixPath(fields.path) : undefined;
    const targetGlob = fields.target ? fields.target.trim() : undefined;
    const expires = fields.expires ? fields.expires.trim() : undefined;
    const author = fields.author ? fields.author.trim() : undefined;

    let active = true;
    let expired = false;
    let stale = false;
    let daysUntilExpiry: number | null = null;

    if (pathGlob && hasPathTraversal(pathGlob)) {
      diagnostics.push({
        line: lineNo,
        code: 'IGNORE-INVALID-PATH',
        severity: 'error',
        message: `Path glob "${pathGlob}" must not contain parent-directory traversal ("..").`,
        raw: rawLine,
      });
      active = false;
    }

    if (!reason) {
      diagnostics.push({
        line: lineNo,
        code: 'IGNORE-MISSING-REASON',
        severity: 'error',
        message: `Suppression for "${ruleId}" is missing a required reason="..." justification and will not be applied.`,
        raw: rawLine,
      });
      active = false;
    }

    if (expires) {
      const expMs = parseCalendarDateUtc(expires);
      if (expMs === null) {
        diagnostics.push({
          line: lineNo,
          code: 'IGNORE-INVALID-EXPIRES',
          severity: 'error',
          message: `Suppression for "${ruleId}" has invalid expires date "${expires}" (expected valid YYYY-MM-DD).`,
          raw: rawLine,
        });
        active = false;
      } else {
        daysUntilExpiry = Math.round((expMs - todayMs) / MS_PER_DAY);
        if (daysUntilExpiry < 0) {
          expired = true;
          active = false;
          diagnostics.push({
            line: lineNo,
            code: 'IGNORE-EXPIRED',
            severity: 'warning',
            message: `Suppression for "${ruleId}" expired on ${expires} (${Math.abs(daysUntilExpiry)} day(s) ago) and is no longer applied.`,
            raw: rawLine,
          });
        } else if (daysUntilExpiry <= staleWarningDays) {
          stale = true;
          diagnostics.push({
            line: lineNo,
            code: 'IGNORE-EXPIRING-SOON',
            severity: 'warning',
            message: `Suppression for "${ruleId}" expires in ${daysUntilExpiry} day(s) on ${expires}.`,
            raw: rawLine,
          });
        }
      }
    } else if (active) {
      diagnostics.push({
        line: lineNo,
        code: 'IGNORE-NO-EXPIRES',
        severity: 'warning',
        message: `Suppression for "${ruleId}" has no expires=YYYY-MM-DD date; consider setting an expiry.`,
        raw: rawLine,
      });
    }

    rules.push({
      line: lineNo,
      ruleId,
      ...(pathGlob ? { path: pathGlob } : {}),
      ...(targetGlob ? { target: targetGlob } : {}),
      reason,
      ...(expires ? { expires } : {}),
      ...(author ? { author } : {}),
      active,
      expired,
      stale,
      daysUntilExpiry,
      raw: rawLine,
    });
  }

  return {
    sourcePath: options.sourcePath ?? null,
    evaluatedAt,
    todayUtc,
    staleWarningDays,
    rules,
    diagnostics,
  };
}

/**
 * Loads and parses a `.skilldeckignore` file from disk.
 */
export function loadSkilldeckIgnoreFile(
  filePath: string,
  options: { now?: Date | string; staleWarningDays?: number } = {},
): ParsedIgnoreFile {
  const resolved = path.resolve(filePath);
  try {
    const content = fs.readFileSync(resolved, 'utf8');
    return parseSkilldeckIgnore(content, {
      ...options,
      sourcePath: resolved,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      sourcePath: resolved,
      evaluatedAt: new Date().toISOString(),
      todayUtc: toUtcDateString(options.now),
      staleWarningDays: options.staleWarningDays ?? 14,
      rules: [],
      diagnostics: [
        {
          line: 0,
          code: 'IGNORE-IO-ERROR',
          severity: 'error',
          message: `Failed to read .skilldeckignore at ${resolved}: ${msg}`,
        },
      ],
    };
  }
}

/**
 * Discovers the first `.skilldeckignore` file in the provided workspace root directories.
 */
export function findSkilldeckIgnoreFile(roots: string[]): string | null {
  for (const root of roots) {
    const candidate = path.resolve(root, '.skilldeckignore');
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore unreadable candidates
    }
  }
  return null;
}

function findMatchingRule(
  rules: IgnoreRule[],
  ruleId: string,
  filePath: string,
  targetName: string,
): IgnoreRule | null {
  for (const rule of rules) {
    if (!rule.active) continue;
    if (!matchesRuleId(rule.ruleId, ruleId)) continue;
    if (rule.path && !matchesPathGlob(rule.path, filePath)) continue;
    if (rule.target && !matchesTarget(rule.target, targetName)) continue;
    return rule;
  }
  return null;
}

/**
 * Applies active `.skilldeckignore` rules to lint issues, Agent-Immune findings,
 * and MCP tool schema validation issues while emitting a complete audit trail.
 */
export function applySkilldeckIgnore(input: ApplyIgnoreInput): IgnoreEvaluationResult {
  const { report, schemaReport, ignore } = input;
  const usedRuleLines = new Set<number>();
  const suppressedFindings: SuppressedFindingRecord[] = [];

  const remainingIssues: LintIssue[] = [];
  let suppressedLintCount = 0;
  for (const issue of report.issues) {
    const matched = findMatchingRule(ignore.rules, issue.ruleId, issue.filePath, issue.targetName);
    if (matched) {
      usedRuleLines.add(matched.line);
      suppressedLintCount += 1;
      suppressedFindings.push({
        source: 'lint',
        ruleId: issue.ruleId,
        severity: issue.severity,
        targetName: issue.targetName,
        filePath: issue.filePath,
        message: issue.message,
        suppressionLine: matched.line,
        suppressionRuleId: matched.ruleId,
        reason: matched.reason,
        ...(matched.expires ? { expires: matched.expires } : {}),
        ...(matched.author ? { author: matched.author } : {}),
        stale: matched.stale,
      });
    } else {
      remainingIssues.push(issue);
    }
  }

  const remainingImmuneFindings: ImmuneFinding[] = [];
  const suppressedImmuneIds = new Set<string>();
  let suppressedImmuneCount = 0;
  for (const finding of report.immune.findings) {
    const matched = findMatchingRule(ignore.rules, finding.ruleId, finding.filePath, finding.targetName);
    if (matched) {
      usedRuleLines.add(matched.line);
      suppressedImmuneCount += 1;
      suppressedImmuneIds.add(finding.id);
      suppressedFindings.push({
        source: 'agent-immune',
        ruleId: finding.ruleId,
        severity: finding.severity,
        targetName: finding.targetName,
        filePath: finding.filePath,
        message: finding.title,
        suppressionLine: matched.line,
        suppressionRuleId: matched.ruleId,
        reason: matched.reason,
        ...(matched.expires ? { expires: matched.expires } : {}),
        ...(matched.author ? { author: matched.author } : {}),
        stale: matched.stale,
      });
    } else {
      remainingImmuneFindings.push(finding);
    }
  }

  const filteredSkillReports = report.immune.skillReports.map((sr) => {
    const kept = sr.findings.filter((f) => !suppressedImmuneIds.has(f.id));
    if (kept.length === sr.findings.length) return sr;
    const verdict =
      kept.some((f) => f.severity === 'critical')
        ? ('quarantine' as const)
        : kept.length > 0
          ? ('caution' as const)
          : ('safe' as const);
    return {
      ...sr,
      findings: kept,
      verdict,
    };
  });

  const safeCount = filteredSkillReports.filter((s) => s.verdict === 'safe').length;
  const cautionCount = filteredSkillReports.filter((s) => s.verdict === 'caution').length;
  const quarantineCount = filteredSkillReports.filter((s) => s.verdict === 'quarantine').length;

  const filteredReport: WorkspaceReport = {
    ...report,
    issues: remainingIssues,
    summary: {
      ...report.summary,
      errorCount: remainingIssues.filter((i) => i.severity === 'error').length,
      warningCount: remainingIssues.filter((i) => i.severity === 'warning').length,
      infoCount: remainingIssues.filter((i) => i.severity === 'info').length,
      quarantineSkillCount: quarantineCount,
    },
    immune: {
      ...report.immune,
      safeCount,
      cautionCount,
      quarantineCount,
      totalFindings: remainingImmuneFindings.length,
      findings: remainingImmuneFindings,
      skillReports: filteredSkillReports,
    },
  };

  let filteredSchemaReport: SchemaValidationReport | undefined = schemaReport;
  let suppressedSchemaCount = 0;
  if (schemaReport) {
    const remainingSchemaIssues: SchemaIssueItem[] = [];
    for (const issue of schemaReport.issues) {
      const virtualPath = `mcp-tools/${issue.toolName}`;
      const matched = findMatchingRule(ignore.rules, issue.code, virtualPath, issue.toolName);
      if (matched) {
        usedRuleLines.add(matched.line);
        suppressedSchemaCount += 1;
        suppressedFindings.push({
          source: 'schema-validator',
          ruleId: issue.code,
          severity: issue.severity,
          targetName: issue.toolName,
          filePath: virtualPath,
          message: issue.message,
          suppressionLine: matched.line,
          suppressionRuleId: matched.ruleId,
          reason: matched.reason,
          ...(matched.expires ? { expires: matched.expires } : {}),
          ...(matched.author ? { author: matched.author } : {}),
          stale: matched.stale,
        });
      } else {
        remainingSchemaIssues.push(issue);
      }
    }
    const errCount = remainingSchemaIssues.filter((i) => i.severity === 'error').length;
    const warnCount = remainingSchemaIssues.filter((i) => i.severity === 'warning').length;
    const infoCount = remainingSchemaIssues.filter((i) => i.severity === 'info').length;
    filteredSchemaReport = {
      ...schemaReport,
      issues: remainingSchemaIssues,
      valid: errCount === 0,
      errorCount: errCount,
      warningCount: warnCount,
      infoCount,
    };
  }

  const unusedRules = ignore.rules
    .filter((r) => r.active && !usedRuleLines.has(r.line))
    .map((r) => ({
      line: r.line,
      ruleId: r.ruleId,
      ...(r.path ? { path: r.path } : {}),
      ...(r.expires ? { expires: r.expires } : {}),
    }));

  return {
    filteredReport,
    filteredSchemaReport,
    auditTrail: {
      sourcePath: ignore.sourcePath,
      evaluatedAt: ignore.evaluatedAt,
      rulesTotal: ignore.rules.length,
      rulesActive: ignore.rules.filter((r) => r.active).length,
      rulesExpired: ignore.rules.filter((r) => r.expired).length,
      rulesStale: ignore.rules.filter((r) => r.stale).length,
      suppressedCount: suppressedFindings.length,
      suppressedLintCount,
      suppressedImmuneCount,
      suppressedSchemaCount,
      suppressedFindings,
      diagnostics: ignore.diagnostics,
      unusedRuleCount: unusedRules.length,
      unusedRules,
    },
  };
}
