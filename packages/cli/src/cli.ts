#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeWorkspaceAsync,
  applySkilldeckIgnore,
  buildSdpack,
  buildSecurityAuditHtml,
  buildSecurityAuditMarkdown,
  buildSecurityJunitXml,
  buildSecuritySarifJson,
  createSuperAgentPlan,
  detectLocalAgents,
  diffPolicySnapshots,
  executeWorkflowGraph,
  exportBundle,
  findSkilldeckIgnoreFile,
  formatPolicyDiffMarkdown,
  loadSkilldeckIgnoreFile,
  probeLlmEndpoint,
  readAndVerifySdpackFile,
  runSuperAgentToolLoop,
  simulatePromptRouting,
  writeSdpackFile,
  type ExportTarget,
  type IgnoreAuditTrail,
  type OpenAiToolDef,
  type ParsedIgnoreFile,
  type ScanOptions,
} from '@skilldeck/core';
import { HUB_META_TOOLS, SkillDeckHub, startStdioMcpHubServer } from '@skilldeck/hub';
import {
  resolveDefaultDemoWorkspace,
  startSkillDeckServer,
} from '@skilldeck/server';

const useColor = !process.env.NO_COLOR && process.stdout.isTTY;
const c = {
  bold: (s: string) => (useColor ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s: string) => (useColor ? `\x1b[2m${s}\x1b[0m` : s),
  cyan: (s: string) => (useColor ? `\x1b[36m${s}\x1b[0m` : s),
  green: (s: string) => (useColor ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s: string) => (useColor ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s: string) => (useColor ? `\x1b[31m${s}\x1b[0m` : s),
};

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

const EXPORT_TARGETS = Object.keys({
  'claude-code': true,
  cursor: true,
  'gemini-cli': true,
  antigravity: true,
  'portable-json': true,
} satisfies Record<ExportTarget, true>);

const VALUE_FLAGS = new Set([
  'path',
  'target',
  'out',
  'port',
  'host',
  'threshold',
  'limit',
  'endpoint',
  'model',
  'format',
  'max-token-delta',
  'ignore',
]);

function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'help';
  const rest = command === 'help' && argv[0]?.startsWith('-') ? argv : argv.slice(1);
  const positionals: string[] = [];
  const flags: ParsedArgs['flags'] = {};
  const paths: string[] = [];
  let missingOut = false;
  let invalidTarget = false;

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]!;
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      const key = token.slice(2, eqIdx > 2 ? eqIdx : undefined);
      const next = rest[i + 1];
      let value: string | undefined;
      if (eqIdx > 2) {
        value = token.slice(eqIdx + 1);
      } else if (VALUE_FLAGS.has(key) && next && !next.startsWith('--') && next !== '-h') {
        value = next;
        i += 1;
      }

      if (key === 'path') {
        // Keep every occurrence, including missing values, until we can check for --help.
        paths.push(value ?? '');
      } else {
        // A valid later value must not hide an earlier invalid --out or --target.
        if (key === 'out' && !value?.trim()) missingOut = true;
        if (key === 'target' && !EXPORT_TARGETS.includes(value ?? '')) invalidTarget = true;
        flags[key] = value ?? true;
      }
    } else if (token === '-h') {
      flags.help = true;
    } else {
      positionals.push(token);
    }
  }

  if (paths.length > 0) {
    if (command !== 'help' && !flags.help && paths.some((p) => !p.trim())) {
      throw new Error('Error: --path requires a non-empty path, e.g. --path ./skills');
    }
    flags.path = paths;
  }
  if (command === 'export' && !flags.help && missingOut) {
    throw new Error('Error: --out requires a non-empty directory, e.g. --out ./bundle. Omit --out for a preview.');
  }

  if (command === 'export' && !flags.help && invalidTarget) {
    throw new Error(`Error: --target must be one of: ${EXPORT_TARGETS.join(', ')}.`);
  }

  return { command, positionals, flags };
}

function buildScanOptionsFromFlags(flags: ParsedArgs['flags']): ScanOptions {
  const rawLimit = flags.limit;
  const startupBudgetLimit = rawLimit === undefined
    ? undefined
    : typeof rawLimit === 'string' && rawLimit.trim() ? Number(rawLimit) : Number.NaN;
  if (startupBudgetLimit !== undefined && (!Number.isSafeInteger(startupBudgetLimit) || startupBudgetLimit <= 0)) {
    throw new Error('Error: --limit requires a positive whole number of tokens, e.g. --limit 12000');
  }
  const rawThreshold = flags.threshold;
  const conflictThreshold = rawThreshold === undefined
    ? undefined
    : typeof rawThreshold === 'string' && rawThreshold.trim() ? Number(rawThreshold) : Number.NaN;
  if (conflictThreshold !== undefined && !Number.isFinite(conflictThreshold)) {
    throw new Error('Error: --threshold requires a finite number, e.g. --threshold 0.24');
  }
  if (Array.isArray(flags.path)) {
    return {
      mode: 'custom',
      paths: flags.path,
      conflictThreshold,
      startupBudgetLimit,
    };
  }

  if (flags.demo) {
    return {
      mode: 'demo',
      paths: [resolveDefaultDemoWorkspace()],
      conflictThreshold,
      startupBudgetLimit,
    };
  }

  return {
    mode: 'local',
    includeBuiltin: Boolean(flags['include-builtin']),
    conflictThreshold,
    startupBudgetLimit,
  };
}

function printHelp(): void {
  console.log(`
${c.bold('SkillDeck CLI')} ${c.dim('v0.6.0')} — Local-first SuperAgent Control Tower, MCP Hub & Agent-Immune Shield

${c.bold('USAGE')}
  skilldeck <command> [options]

${c.bold('COMMANDS')}
  scan                  Scan Agent Skills (Antigravity/Claude/Cursor/Codex/DSH/ZCode) & MCP configs
    --format <fmt>      text, json, sarif, or junit (default: text)
    --out <file>        Write SARIF/JUnit/JSON report to file
    --ignore <file>     Apply explicit .skilldeckignore suppression file (auto-discovered by default)
    --no-ignore         Disable .skilldeckignore suppression loading
    --strict            Exit non-zero if errors or quarantined skills are detected
  lint                  Audit spec compliance, broken links, and hardcoded secrets
  immune                Run dual-layer Agent-Immune audit (ToxicSkills + agent-immune SQLite/JSONL pitfall antibodies)
  schema                Validate aggregated MCP tool JSON Schemas for collisions & privilege risks
  audit                 Export self-contained offline security audit report (markdown or zero-CDN html)
  budget                Analyze always-on startup vs. on-demand context token costs
  conflicts             Detect overlapping bilingual trigger phrases across skills
  route "<prompt>"      Simulate which skills activate for a user prompt
  agents                Detect locally installed CLI agents (agy, ollama, claude, gemini, codex, gh)
  run "<goal>"          Plan and run a SuperAgent workflow under Agent-Immune guardrails
  hub                   Start the real stdio MCP Aggregation Gateway (Meta-Server)
  export                Export sanitized cross-platform bundle (secrets stripped)
    --target <format>   ${EXPORT_TARGETS.join(', ')} (default: claude-code)
    --out <dir>         Write files to this directory; omit for a preview
  pack                  Export verified .sdpack bundle with SHA-256 integrity manifest
    --target <format>   Bundle format (default: portable-json)
    --out <file>        Output .sdpack file path (omit to print JSON)
  verify-pack <file>    Verify .sdpack SHA-256 manifest, rootHash & path safety (--strict)
  diff <base> <cand>    Compare two scan JSON snapshots & detect policy regressions
    --format <fmt>      text, markdown, or json (default: text)
    --max-token-delta   Fail if always-on startup tokens increase past limit
    --strict            Fail on warning-level regressions too
  serve                 Launch the local REST API + bilingual Web Control Tower

${c.bold('COMMON OPTIONS')}
  --demo                Use bundled bilingual demo workspace
  --local               Scan standard local agent dirs (~/.gemini, ~/.claude, ~/.cursor, ~/.codex, ~/.dsh, ~/.zcode)
  --path <dir>          Scan one or more custom directories (repeatable)
  --include-builtin     Include built-in Antigravity skills during --local scan
  --limit <tokens>      Set the startup token budget (positive whole number)
  --threshold <number>  Set the conflict similarity cutoff (default: 0.24)
  --json                Output machine-readable JSON (ideal for CI)
`);
}

function renderBar(ratio: number, width = 20): string {
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  const { command, positionals, flags } = parsed;

  if (command === 'help' || flags.help) {
    printHelp();
    return;
  }

  const asJson = Boolean(flags.json);

  if (command === 'hub') {
    const scanOptions = buildScanOptionsFromFlags(flags);
    startStdioMcpHubServer({ scanOptions });
    return;
  }

  if (command === 'serve') {
    const port = flags.port ? Number(flags.port) : 4173;
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    const defaultMode = flags.local ? 'local' : 'demo';

    const { url } = await startSkillDeckServer({ port, host, defaultMode });
    console.log(`\n  ${c.bold(c.cyan('SkillDeck Control Tower v0.2'))} running at ${c.bold(url)}`);
    console.log(`  ${c.dim(`Default workspace mode: ${defaultMode} (switchable live inside the UI)`)}`);
    console.log(`  ${c.dim('Press Ctrl+C to stop.')}\n`);
    return;
  }

  if (command === 'agents') {
    const agents = await detectLocalAgents();
    if (asJson) {
      console.log(JSON.stringify(agents, null, 2));
      return;
    }
    console.log(`\n${c.bold('Detected Local AI CLI Agents & Runtimes')}\n`);
    for (const a of agents) {
      const badge = a.available ? c.green('READY  ') : c.dim('MISSING');
      console.log(`  ${badge} ${c.cyan(a.name.padEnd(22))} (${a.command}) — ${a.statusNote}`);
      if (a.models && a.models.length > 0) {
        console.log(`          Models: ${a.models.join(', ')}`);
      }
    }
    console.log('');
    return;
  }

  if (command === 'verify-pack') {
    const packFile = positionals[0];
    if (!packFile) {
      console.error(c.red('Error: Provide a .sdpack path, e.g. skilldeck verify-pack bundle.sdpack'));
      process.exitCode = 1;
      return;
    }
    const result = readAndVerifySdpackFile(packFile, { strict: Boolean(flags.strict) });
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const status = result.valid ? c.green('VALID') : c.red('INVALID');
      console.log(
        `\n${c.bold('SDPack Verification')} — ${status} (${result.checkedFiles} files, ` +
          `${result.errors.length} errors, ${result.warnings.length} warnings)`,
      );
      if (result.rootHash) {
        console.log(`  rootHash: ${c.dim(result.rootHash)}`);
      }
      for (const issue of [...result.errors, ...result.warnings]) {
        const badge = issue.severity === 'error' ? c.red('ERROR') : c.yellow('WARN ');
        console.log(`  ${badge} ${c.bold(issue.code)} ${issue.message}`);
      }
      console.log('');
    }
    if (!result.valid) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'diff') {
    const baseFile = positionals[0];
    const candFile = positionals[1];
    if (!baseFile || !candFile) {
      console.error(c.red('Error: Usage: skilldeck diff <baseline.json> <candidate.json> [--format text|markdown|json]'));
      process.exitCode = 1;
      return;
    }
    const baseline = JSON.parse(fs.readFileSync(path.resolve(baseFile), 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const candidate = JSON.parse(fs.readFileSync(path.resolve(candFile), 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const rawMaxDelta = flags['max-token-delta'];
    const maxTokenDelta =
      typeof rawMaxDelta === 'string' && rawMaxDelta.trim() ? Number(rawMaxDelta) : undefined;
    if (maxTokenDelta !== undefined && (!Number.isFinite(maxTokenDelta) || maxTokenDelta < 0)) {
      throw new Error('Error: --max-token-delta must be a non-negative number.');
    }
    const diff = diffPolicySnapshots(baseline, candidate, {
      failOnWarning: Boolean(flags.strict),
      maxTokenDelta,
    });
    const format = asJson
      ? 'json'
      : typeof flags.format === 'string'
        ? flags.format.toLowerCase()
        : 'text';
    if (format === 'json') {
      console.log(JSON.stringify(diff, null, 2));
    } else if (format === 'markdown' || format === 'md') {
      process.stdout.write(formatPolicyDiffMarkdown(diff));
    } else if (format === 'text') {
      const gate = diff.gatePassed ? c.green('PASS') : c.red('FAIL');
      const d = diff.scoreDeltas;
      console.log(
        `\n${c.bold('SkillDeck Policy Diff')} — Gate: ${gate} ` +
          `(Health ${d.healthScore >= 0 ? '+' : ''}${d.healthScore}, ` +
          `Immunity ${d.immunityScore >= 0 ? '+' : ''}${d.immunityScore}, ` +
          `Tokens ${d.alwaysOnTokens >= 0 ? '+' : ''}${d.alwaysOnTokens})\n`,
      );
      for (const r of diff.regressions) {
        const badge = r.severity === 'error' ? c.red('ERROR') : c.yellow('WARN ');
        console.log(`  ${badge} ${c.bold(r.code)} ${r.message}`);
      }
      for (const imp of diff.improvements) {
        console.log(`  ${c.green('GOOD ')} ${imp}`);
      }
      console.log('');
    } else {
      throw new Error('Error: --format must be text, markdown, or json.');
    }
    if (!diff.gatePassed) {
      process.exitCode = 1;
    }
    return;
  }

  const scanOpts = buildScanOptionsFromFlags(flags);
  const rawReport = await analyzeWorkspaceAsync(scanOpts);

  let loadedIgnore: ParsedIgnoreFile | null = null;
  if (!flags['no-ignore'] && (command === 'scan' || command === 'lint' || command === 'immune')) {
    if (typeof flags.ignore === 'string' && flags.ignore.trim()) {
      loadedIgnore = loadSkilldeckIgnoreFile(flags.ignore);
    } else if (flags.ignore === true) {
      throw new Error('Error: --ignore requires a file path, e.g. --ignore .skilldeckignore');
    } else {
      const candidateRoots = scanOpts.paths ? [...scanOpts.paths] : [process.cwd()];
      const discovered = findSkilldeckIgnoreFile(candidateRoots);
      if (discovered) {
        loadedIgnore = loadSkilldeckIgnoreFile(discovered);
      }
    }
  }

  let report = rawReport;
  let ignoreAudit: IgnoreAuditTrail | undefined;
  const hubForGate = command === 'scan' ? new SkillDeckHub() : null;
  let schemaReport = hubForGate ? hubForGate.validateHubSchemas() : undefined;

  if (loadedIgnore) {
    const applied = applySkilldeckIgnore({
      report: rawReport,
      schemaReport,
      ignore: loadedIgnore,
    });
    report = applied.filteredReport;
    schemaReport = applied.filteredSchemaReport;
    ignoreAudit = applied.auditTrail;

    for (const d of ignoreAudit.diagnostics) {
      const tag = d.severity === 'error' ? c.red(d.code) : c.yellow(d.code);
      const loc = d.line > 0 ? `.skilldeckignore:${d.line}` : '.skilldeckignore';
      console.error(`  ${tag} [${loc}] ${d.message}`);
    }
  }

  if (command === 'scan') {
    const rawFormat = asJson
      ? 'json'
      : typeof flags.format === 'string'
        ? flags.format.toLowerCase()
        : 'text';
    if (!['text', 'json', 'sarif', 'junit'].includes(rawFormat)) {
      throw new Error('Error: --format for scan must be text, json, sarif, or junit.');
    }

    if (rawFormat === 'sarif' || rawFormat === 'junit') {
      const activeSchemaReport = schemaReport ?? new SkillDeckHub().validateHubSchemas();
      const output =
        rawFormat === 'sarif'
          ? buildSecuritySarifJson({ report, schemaReport: activeSchemaReport, ignoreAudit })
          : buildSecurityJunitXml({ report, schemaReport: activeSchemaReport, ignoreAudit });
      if (typeof flags.out === 'string' && flags.out.trim()) {
        const dest = path.resolve(flags.out);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, output, 'utf8');
        console.log(`Wrote ${rawFormat} security-gate report to ${dest}`);
      } else {
        process.stdout.write(output);
      }
      if (
        Boolean(flags.strict) &&
        (report.summary.errorCount > 0 || report.summary.quarantineSkillCount > 0 || !activeSchemaReport.valid)
      ) {
        process.exitCode = 1;
      }
      return;
    }

    if (rawFormat === 'json') {
      const payload = ignoreAudit ? { ...report, suppressions: ignoreAudit } : report;
      const serialized = `${JSON.stringify(payload, null, 2)}\n`;
      if (typeof flags.out === 'string' && flags.out.trim()) {
        const dest = path.resolve(flags.out);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, serialized, 'utf8');
        console.log(`Wrote json scan report to ${dest}`);
      } else {
        process.stdout.write(serialized);
      }
      if (Boolean(flags.strict) && (report.summary.errorCount > 0 || report.summary.quarantineSkillCount > 0)) {
        process.exitCode = 1;
      }
      return;
    }

    const scoreColor =
      report.summary.healthScore >= 85
        ? c.green
        : report.summary.healthScore >= 60
          ? c.yellow
          : c.red;

    console.log(`\n${c.bold('SkillDeck Scan Report')} ${c.dim(`(${report.mode})`)}`);
    console.log(
      `Health: ${scoreColor(c.bold(`${report.summary.healthScore}/100`))}  |  ` +
        `Immunity: ${c.bold(`${report.summary.immunityScore}/100`)}  |  ` +
        `Skills: ${c.bold(String(report.summary.skillCount))}  |  ` +
        `MCP Servers: ${c.bold(String(report.summary.mcpServerCount))}  |  ` +
        `Always-On: ${c.bold(report.budget.totalAlwaysOnTokens.toLocaleString())}t`,
    );
    const supNote = ignoreAudit
      ? `  |  Suppressed: ${c.cyan(String(ignoreAudit.suppressedCount))}` +
        (ignoreAudit.rulesExpired > 0 ? c.yellow(` (${ignoreAudit.rulesExpired} expired)`) : '')
      : '';
    console.log(
      `Issues: ${c.red(`${report.summary.errorCount} errors`)}, ` +
        `${c.yellow(`${report.summary.warningCount} warnings`)}  |  ` +
        `Quarantined Skills: ${c.red(String(report.summary.quarantineSkillCount))}  |  ` +
        `Pitfall Antibodies (agent-immune): ${c.cyan(String(report.immune.agentImmuneBridge.activePitfallCount))}${supNote}\n`,
    );
    return;
  }

  if (command === 'immune') {
    if (asJson) {
      console.log(JSON.stringify(report.immune, null, 2));
      return;
    }
    const { immune } = report;
    console.log(
      `\n${c.bold('Agent-Immune Dual-Layer Report')} — Immunity ${c.bold(`${immune.immunityScore}/100`)} ` +
        `(Safe=${immune.safeCount}, Caution=${immune.cautionCount}, Quarantine=${immune.quarantineCount})\n`,
    );
    if (immune.findings.length > 0) {
      console.log(c.bold('Security Findings (ToxicSkills / Prompt Injection):'));
      for (const f of immune.findings) {
        console.log(`  ${c.red(f.severity.toUpperCase().padEnd(8))} ${c.bold(f.ruleId)} [${f.targetName}] ${f.title}`);
        console.log(`           Evidence: ${c.dim(f.evidence)}`);
      }
      console.log('');
    }
    console.log(
      c.bold(
        `agent-immune Pitfall Antibodies (${immune.agentImmuneBridge.activePitfallCount} active across ${immune.agentImmuneBridge.detectedStores.filter((s) => s.exists).length} store(s)):`,
      ),
    );
    for (const ab of immune.agentImmuneBridge.pitfallAntibodies.slice(0, 8)) {
      console.log(`  • [${c.cyan(ab.trigger_pattern)}] AVOID: ${ab.symptom} -> DO: ${ab.prescription}`);
    }
    console.log('');
    if (immune.quarantineCount > 0 && flags.strict) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'chat') {
    const goal = positionals.join(' ').trim();
    if (!goal) {
      console.error(c.red('Error: Provide a prompt, e.g. skilldeck chat --local "帮我检查本机冲突技能"'));
      process.exitCode = 1;
      return;
    }
    const endpoint =
      typeof flags.endpoint === 'string'
        ? flags.endpoint
        : process.env.SKILLDECK_LLM_BASE_URL || 'http://127.0.0.1:11434/v1';
    let model =
      typeof flags.model === 'string'
        ? flags.model
        : process.env.SKILLDECK_LLM_MODEL || '';
    const apiKey = process.env.SKILLDECK_LLM_API_KEY || undefined;

    if (!model) {
      const probed = await probeLlmEndpoint(endpoint, apiKey, 3000);
      model = probed.ok && probed.models[0] ? probed.models[0] : 'gpt-4o-mini';
    }

    const hub = new SkillDeckHub();
    const tools: OpenAiToolDef[] = HUB_META_TOOLS.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    }));

    const chatRes = await runSuperAgentToolLoop({
      goal,
      llm: { endpoint, model, apiKey, maxTurns: 6 },
      tools,
      report,
      executeTool: async (toolName, args) => {
        const exec = await hub.executeMetaTool(toolName, args, scanOpts, 'superagent');
        return {
          ok: exec.ok,
          contentText: exec.contentText,
          durationMs: exec.trace.durationMs,
          immuneAction: exec.trace.immuneAction,
        };
      },
    });

    if (asJson) {
      console.log(JSON.stringify(chatRes, null, 2));
      return;
    }
    if (!chatRes.ok) {
      console.error(c.red(`SuperAgent Error (${endpoint} / ${model}): ${chatRes.error}`));
      process.exitCode = 1;
      return;
    }
    console.log(
      `\n${c.bold('SuperAgent Live Response')} ${c.dim(`(${chatRes.model} · ${chatRes.mode} · ${chatRes.turns} turns · ${chatRes.totalDurationMs}ms · ${chatRes.usage.totalTokens}t)`)}\n`,
    );
    if (chatRes.toolTraces.length > 0) {
      console.log(c.bold('Tool Calls Executed:'));
      for (const tr of chatRes.toolTraces) {
        console.log(`  • [T${tr.turn}] ${c.cyan(tr.toolName)} (${tr.durationMs}ms, immune=${tr.immuneAction})`);
      }
      console.log('');
    }
    console.log(chatRes.finalAnswer);
    console.log('');
    return;
  }

  if (command === 'run') {
    const goal = positionals.join(' ').trim();
    if (!goal) {
      console.error(c.red('Error: Please provide a goal, e.g. skilldeck run --demo "Deploy Cloudflare Worker"'));
      process.exitCode = 1;
      return;
    }
    const plan = await createSuperAgentPlan({ goal, report });
    const run = await executeWorkflowGraph({
      graph: plan.workflowGraph,
      report,
      mode: flags.live ? 'live' : 'dry-run',
      goalContext: goal,
    });
    if (asJson) {
      console.log(JSON.stringify({ plan, run }, null, 2));
      return;
    }
    console.log(`\n${c.bold('SuperAgent Execution')} (${run.mode}, status=${run.status}, ${run.totalDurationMs}ms)`);
    for (const st of run.steps) {
      const badge = st.status === 'ok' ? c.green('OK   ') : c.red(st.status.toUpperCase().padEnd(5));
      console.log(`  ${st.step}. ${badge} [${st.type}] ${c.cyan(st.label)} (${st.durationMs}ms)`);
      console.log(`     ${c.dim(st.output.split('\n')[0] ?? '')}`);
    }
    console.log('');
    return;
  }

  if (command === 'lint') {
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            healthScore: report.summary.healthScore,
            immunityScore: report.summary.immunityScore,
            errorCount: report.summary.errorCount,
            warningCount: report.summary.warningCount,
            issues: report.issues,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(
        `\n${c.bold('SkillDeck Lint')} — Health ${c.bold(`${report.summary.healthScore}/100`)} ` +
          `(${report.summary.errorCount} errors, ${report.summary.warningCount} warnings, ${report.summary.infoCount} info)\n`,
      );
      for (const issue of report.issues) {
        const badge =
          issue.severity === 'error'
            ? c.red('ERROR')
            : issue.severity === 'warning'
              ? c.yellow('WARN ')
              : c.dim('INFO ');
        console.log(`  ${badge} ${c.bold(issue.ruleId)} [${issue.targetName}] ${issue.message}`);
      }
      console.log('');
    }
    const strict = Boolean(flags.strict);
    if (report.summary.errorCount > 0 || (strict && report.summary.warningCount > 0)) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'schema') {
    const hub = new SkillDeckHub();
    const result = hub.validateHubSchemas();
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `\n${c.bold('MCP Tool Schema Compliance')} — Score ${c.bold(`${result.complianceScore}/100`)} ` +
          `(${result.checkedTools} tools, ${result.errorCount} errors, ${result.warningCount} warnings, ${result.infoCount} info)\n`,
      );
      for (const issue of result.issues) {
        const badge =
          issue.severity === 'error'
            ? c.red('ERROR')
            : issue.severity === 'warning'
              ? c.yellow('WARN ')
              : c.dim('INFO ');
        console.log(`  ${badge} ${c.bold(issue.code)} [${issue.toolName}${issue.parameter ? `.${issue.parameter}` : ''}] ${issue.message}`);
      }
      console.log('');
    }
    if (!result.valid || (Boolean(flags.strict) && result.warningCount > 0)) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === 'audit') {
    const format = typeof flags.format === 'string' ? flags.format.toLowerCase() : 'markdown';
    if (format !== 'markdown' && format !== 'html') {
      throw new Error('Error: --format must be markdown or html.');
    }
    const hub = new SkillDeckHub();
    const snap = hub.getStatusSnapshot(report);
    const schemaReport = hub.validateHubSchemas();
    const blockedTraceCount = snap.traces.filter(
      (t) => t.status === 'blocked' || t.status === 'quarantined',
    ).length;
    const output =
      format === 'html'
        ? buildSecurityAuditHtml({
            report,
            quarantineQueue: snap.quarantineQueue,
            blockedTraceCount,
            schemaReport,
          })
        : buildSecurityAuditMarkdown({
            report,
            quarantineQueue: snap.quarantineQueue,
            blockedTraceCount,
            schemaReport,
          });
    if (typeof flags.out === 'string' && flags.out.trim()) {
      const dest = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, output, 'utf8');
      console.log(`Wrote ${format} security audit report to ${dest}`);
    } else {
      process.stdout.write(output);
    }
    return;
  }

  if (command === 'budget') {
    if (asJson) {
      console.log(JSON.stringify(report.budget, null, 2));
      return;
    }
    const { budget } = report;
    const ratio = budget.totalAlwaysOnTokens / Math.max(1, budget.recommendedStartupLimit);
    console.log(`\n${c.bold('Context Budget Analysis')}`);
    console.log(
      `Always-On Startup: ${c.bold(budget.totalAlwaysOnTokens.toLocaleString())} / ` +
        `${budget.recommendedStartupLimit.toLocaleString()} tokens (${budget.startupUtilizationPct}%)`,
    );
    console.log(`  ${c.cyan(renderBar(ratio, 32))}\n`);
    return;
  }

  if (command === 'conflicts') {
    if (asJson) {
      console.log(JSON.stringify(report.conflicts, null, 2));
      return;
    }
    console.log(`\n${c.bold('Trigger Conflict Radar')} (${report.conflicts.length} pairs)\n`);
    for (const pair of report.conflicts) {
      console.log(
        `  ${pair.severity.toUpperCase().padEnd(6)} ${Math.round(pair.similarity * 100)}%  ${c.cyan(pair.skillA.name)} ↔ ${c.cyan(pair.skillB.name)}`,
      );
    }
    console.log('');
    return;
  }

  if (command === 'route') {
    const prompt = positionals.join(' ').trim();
    if (!prompt) {
      console.error(c.red('Error: Please provide a prompt string.'));
      process.exitCode = 1;
      return;
    }
    const result = simulatePromptRouting(prompt, report.skills, report.mcpServers);
    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`\n${c.bold('Prompt Routing Simulation')}: "${result.prompt}"`);
    for (const m of result.matches) {
      console.log(`  ${Math.round(m.score * 100)}%  ${c.cyan(m.skillName)} (+${m.bodyTokens}t)`);
    }
    console.log('');
    return;
  }

  if (command === 'pack') {
    const rawTarget = typeof flags.target === 'string' ? flags.target : 'portable-json';
    if (!EXPORT_TARGETS.includes(rawTarget)) {
      throw new Error(`Error: --target must be one of: ${EXPORT_TARGETS.join(', ')}.`);
    }
    const bundle = buildSdpack({
      target: rawTarget as ExportTarget,
      skills: report.skills,
      mcpServers: report.mcpServers,
      healthScore: report.summary.healthScore,
      immunityScore: report.summary.immunityScore,
    });
    if (typeof flags.out === 'string' && flags.out.trim()) {
      const dest = writeSdpackFile(bundle, flags.out);
      if (asJson) {
        console.log(
          JSON.stringify(
            {
              out: dest,
              schema: bundle.schema,
              fileCount: bundle.summary.fileCount,
              totalBytes: bundle.summary.totalBytes,
              redactedSecretCount: bundle.summary.redactedSecretCount,
              rootHash: bundle.manifest.rootHash,
            },
            null,
            2,
          ),
        );
      } else {
        console.log(
          `Packed ${bundle.summary.fileCount} files (${bundle.summary.totalBytes} bytes, ` +
            `${bundle.summary.redactedSecretCount} secrets redacted) -> ${dest}\n` +
            `rootHash: ${bundle.manifest.rootHash}`,
        );
      }
    } else {
      process.stdout.write(`${JSON.stringify(bundle, null, 2)}\n`);
    }
    return;
  }

  if (command === 'export') {
    const target = (typeof flags.target === 'string' ? flags.target : 'claude-code') as ExportTarget;
    const bundle = exportBundle(target, report.skills, report.mcpServers);
    if (typeof flags.out === 'string') {
      const outDir = path.resolve(flags.out);
      // Distinct sources can normalize to the same filename. Preflight the whole
      // bundle so even the first write (e.g. a plugin manifest) cannot clobber data.
      const seen = new Set<string>();
      for (const { relativePath } of bundle.files) {
        if (seen.has(relativePath)) {
          throw new Error(
            `Error: Duplicate export path: ${relativePath}. Rename the conflicting skills or use --target portable-json.`,
          );
        }
        seen.add(relativePath);
      }
      for (const file of bundle.files) {
        const dest = path.join(outDir, file.relativePath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, file.content, 'utf8');
      }
    }
    if (asJson) {
      console.log(JSON.stringify(bundle, null, 2));
    } else {
      console.log(`Exported ${bundle.files.length} files for ${target} (${bundle.redactedSecretCount} secrets redacted).`);
    }
    return;
  }

  console.error(c.red(`Unknown command: "${command}". Run "skilldeck --help" for usage.`));
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(c.red(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
