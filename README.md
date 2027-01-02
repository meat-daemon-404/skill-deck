# Skill Deck (`skill-deck` v0.6.0)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://github.com/meat-daemon-404/skill-deck)
[![CI](https://github.com/meat-daemon-404/skill-deck/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/meat-daemon-404/skill-deck/actions/workflows/ci.yml)
[![Live Audit Report](https://img.shields.io/badge/Pages-Audit%20Report-4ec48b)](https://meat-daemon-404.github.io/skill-deck/)
[![SARIF 2.1.0](https://img.shields.io/badge/Pages-SARIF%202.1.0-6ea8fe)](https://meat-daemon-404.github.io/skill-deck/skilldeck.sarif.json)
[![JUnit XML](https://img.shields.io/badge/Pages-JUnit%20XML-e0a94c)](https://meat-daemon-404.github.io/skill-deck/skilldeck.junit.xml)
[![.skilldeckignore](https://img.shields.io/badge/Pages-.skilldeckignore-b892ff)](https://meat-daemon-404.github.io/skill-deck/skilldeckignore.example)

[English](README.md) | [简体中文](README.zh-CN.md)

> **Local-First SuperAgent Control Tower, MCP Aggregation Gateway, Self-Evolving Immune Bridge & Transactional Skill Vault** — Manage skills, MCP servers, token budgets, and `agent-immune` v3.0.0 pitfall immunity across Claude Code, Codex, Cursor, ZCode, DeepSeek Harness (DSH), Gemini CLI, and Windsurf from a single CLI and web dashboard.

## Core Capabilities

1. **Unified Multi-Agent Skill Vault (`packages/core/src/vault.ts`)**
   - Atomic, transactional skill installation, symlink/copy synchronization, snapshot rollback, and drift detection across 7 local agent harnesses.
2. **MCP Aggregation Gateway & Budget Guard (`packages/hub/src/hub.ts`)**
   - Multiplexes multiple upstream MCP servers behind a single local endpoint with per-tool latency telemetry, schema deduplication, and token cost caps.
3. **Native `agent-immune` v3.0.0 Dual-Layer Shield (`packages/core/src/agent-immune-bridge.ts`)**
   - **7-Platform Immune Store Discovery**: Automatically locates and federates SQLite antibody stores across DSH, Claude Code, Cursor, Codex, ZCode, Windsurf, and Gemini CLI (`discoverAgentImmuneStores`, `federateAgentImmuneRules`).
   - **Project DNA Lockfile Sync**: Compiles and verifies `.immune/vaccine.lock.json` (`compileVaccineLockfile`, `verifyVaccineLockfile`, `applyVaccineLockfile`) with fail-closed SHA-256 integrity checks.
   - **Pre-Flight Tool Interceptor**: Evaluates every tool call before execution (`preflightCheckToolCall`) with a 0–100 blast-radius score (`allow` / `warn` / `rewrite` / `block`) and safe command rewriting.
4. **MCP Tool Schema Compliance Validator (`packages/core/src/schema-validator.ts`)**
   - Validates aggregated MCP tool JSON Schemas for missing/invalid `type` fields, undeclared `required` properties, duplicate tool names, case/separator parameter collisions, prototype-pollution keys (`__proto__`, `constructor`, `prototype`), and unconstrained high-privilege parameters.
   - Exposed via `skilldeck schema [--strict] [--json]` and `GET/POST /api/hub/validate-schemas`.
5. **Offline Security Audit Report Exporter (`packages/core/src/audit-report.ts`)**
   - Exports self-contained **Markdown** and **zero-CDN HTML** reports (with inline SVG risk distribution chart and strict `default-src 'none'` CSP) summarizing skills risk tiers, immune interceptions, quarantine statistics, redacted secrets, and schema compliance.
   - Exposed via `skilldeck audit --demo --format html --out audit.html` and `GET/POST /api/immune/audit-report?format=markdown|html|json`.
6. **Verified `.sdpack` Bundle Export & Integrity Verification (`packages/core/src/sdpack.ts`)**
   - Packages sanitized cross-platform skills and redacted MCP configs into a deterministic `skilldeck.sdpack.v1` archive with per-file byte sizes, SHA-256 digests, canonical `rootHash`, path-traversal rejection, duplicate guards, and residual secret scanning.
   - Exposed via `skilldeck pack --demo --out bundle.sdpack`, `skilldeck verify-pack bundle.sdpack [--strict]`, and `POST /api/export/sdpack` + `POST /api/export/verify-sdpack`.
7. **Policy & Security Posture Diff Gate (`packages/core/src/policy-diff.ts`)**
   - Compares two SkillDeck workspace snapshots (health/immunity/token deltas, skill verdict changes, new/removed MCP secret findings, antibody diffs) and fails CI on regressions (`--max-token-delta`, `--strict`).
   - Exposed via `skilldeck diff baseline.json candidate.json [--format text|markdown|json]` and `POST /api/policy/diff`.
8. **SARIF 2.1.0 & JUnit XML Security-Gate Exporters (`packages/core/src/gate-export.ts`)**
   - Emits GitHub Code Scanning **SARIF 2.1.0** (`skilldeck scan --demo --format sarif --out skilldeck.sarif.json`) and CI-compatible **JUnit XML** (`skilldeck scan --demo --format junit --out skilldeck.junit.xml`) covering lint issues, Agent-Immune static findings/quarantined skills, and MCP tool schema compliance (`--strict` exits non-zero on errors/quarantines).
   - Live demo artifacts published on GitHub Pages: [Audit HTML](https://meat-daemon-404.github.io/skill-deck/) · [Audit Markdown](https://meat-daemon-404.github.io/skill-deck/audit-report.md) · [SARIF 2.1.0](https://meat-daemon-404.github.io/skill-deck/skilldeck.sarif.json) · [JUnit XML](https://meat-daemon-404.github.io/skill-deck/skilldeck.junit.xml) · [Scan JSON](https://meat-daemon-404.github.io/skill-deck/skilldeck.scan.json) · [`.skilldeckignore` Sample](https://meat-daemon-404.github.io/skill-deck/skilldeckignore.example) · [`.sdpack` Bundle](https://meat-daemon-404.github.io/skill-deck/demo.sdpack).
9. **Audited `.skilldeckignore` Suppressions (`packages/core/src/ignore.ts`)**
   - Supports rule ID globs (`SD007`, `IMM-*`, `*`), POSIX path globs (`path="skills/legacy/**"`), target filters, **required `reason="..."`** (fail-closed if omitted), optional `author=`, and **`expires=YYYY-MM-DD`** expiry dates.
   - Emits explicit diagnostics when rules are missing a reason (`IGNORE-MISSING-REASON`), have invalid/expired dates (`IGNORE-INVALID-EXPIRES` / `IGNORE-EXPIRED`), or are expiring within 14 days (`IGNORE-EXPIRING-SOON`). Expired rules automatically stop applying!
   - Auto-discovered during `scan`, `lint`, and `immune` (override with `--ignore <file>` or `--no-ignore`), and recorded directly in **SARIF 2.1.0** (`suppressions` + `toolExecutionNotifications`), **JUnit XML** (`skilldeck.suppressions` suite), and **JSON** (`suppressions` audit trail).

### Sample `.skilldeckignore`

```text
# Active suppression: ruleId + path glob + required reason + expiry date
SD007 path="examples/demo-workspace/.codex/skills/monolithic-legacy-audit/**" reason="Legacy audit fixture kept intentionally for baseline routing demos" expires=2027-12-31 author=skilldeck-maintainers

# Expired rule: emits IGNORE-EXPIRED warning and stops hiding SD104
SD104 path="examples/demo-workspace/.mcp.json" reason="Temporary demo @latest pin allowance" expires=2026-01-01 author=skilldeck-maintainers
```

## Runtime Firewall Benchmark (1,000 Checks)

Run `node scripts/bench-immune.mjs` after `pnpm build`:

| Metric | Value (`node v24.20.0`, win32) |
| --- | ---: |
| Total Time (1,000 checks) | `6.09 ms` |
| Throughput | `164,123 ops/s` |
| Mean Latency | `5.92 µs` |
| P50 Latency | `3.80 µs` |
| P95 Latency | `9.50 µs` |
| P99 Latency | `32.30 µs` |

## Monorepo Architecture

```text
skill-deck/
├── apps/web/                         # Web dashboard
├── packages/
│   ├── core/                         # Skill vault, routing and agent-immune bridge
│   ├── hub/                          # MCP aggregation gateway
│   ├── server/                       # Local HTTP server
│   └── cli/                          # Command-line interface
├── package.json
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

## Quick Start

Use Node.js 22 and the pnpm version pinned in the root `package.json`. Build first so the workspace packages can resolve each other’s types and JavaScript.

```bash
git clone https://github.com/meat-daemon-404/skill-deck.git
cd skill-deck
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
node packages/cli/dist/cli.js schema --demo
node packages/cli/dist/cli.js audit --demo --format html --out ./audit-report.html
node packages/cli/dist/cli.js pack --demo --out ./demo.sdpack
node packages/cli/dist/cli.js verify-pack ./demo.sdpack
node packages/cli/dist/cli.js scan --demo --json > ./baseline.json
node packages/cli/dist/cli.js scan --demo --ignore examples/demo-workspace/.skilldeckignore --format sarif --out ./skilldeck.sarif.json
node packages/cli/dist/cli.js scan --demo --format junit --out ./skilldeck.junit.xml
node packages/cli/dist/cli.js scan --demo --no-ignore
node packages/cli/dist/cli.js diff ./baseline.json ./baseline.json --format markdown
node scripts/bench-immune.mjs
```

## License

Released under the [MIT License](LICENSE).
