import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeWorkspace,
  buildSecurityAuditData,
  buildSecurityAuditHtml,
  buildSecurityAuditMarkdown,
  validateToolSchemas,
} from '../src/index.js';

describe('MCP tool schema compliance validator', () => {
  it('passes valid tool schemas cleanly', () => {
    const res = validateToolSchemas([
      {
        name: 'search_docs',
        serverName: 'docs',
        description: 'Search local documentation index by keyword query.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search text' },
            limit: { type: 'integer', minimum: 1 },
          },
          required: ['query'],
        },
      },
    ]);
    expect(res.valid).toBe(true);
    expect(res.errorCount).toBe(0);
    expect(res.warningCount).toBe(0);
    expect(res.complianceScore).toBe(100);
  });

  it('catches duplicate tools, invalid types, missing required props, collisions, prototype keys, and privilege risks', () => {
    const res = validateToolSchemas([
      {
        name: 'exec_task',
        serverName: 's1',
        description: 'short',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: { type: 'string' },
            file_path: { type: 'bogus_type' },
            command: { type: 'string' },
            __proto__: { type: 'string' },
          },
          required: ['missingProp', 'filePath', 'filePath'],
        },
      },
      {
        name: 'exec_task',
        serverName: 's2',
        description: 'Duplicate tool name from another server.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'EXEC_TASK',
        serverName: 's3',
        description: 'Case-insensitive collision tool name.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
    ]);

    expect(res.valid).toBe(false);
    const codes = new Set(res.issues.map((i) => i.code));
    expect(codes.has('SCHEMA-DUPLICATE-TOOL')).toBe(true);
    expect(codes.has('SCHEMA-CASE-COLLISION-TOOL')).toBe(true);
    expect(codes.has('SCHEMA-INVALID-TYPE')).toBe(true);
    expect(codes.has('SCHEMA-REQUIRED-MISSING-PROP')).toBe(true);
    expect(codes.has('SCHEMA-REQUIRED-DUPLICATE')).toBe(true);
    expect(codes.has('SCHEMA-PARAM-COLLISION')).toBe(true);
    expect(codes.has('SCHEMA-PRIVILEGE-RISK')).toBe(true);
    expect(codes.has('SCHEMA-MISSING-DESCRIPTION')).toBe(true);
  });

  it('flags missing inputSchema and non-object root schemas', () => {
    const res = validateToolSchemas([
      { name: 'no_schema', description: 'Missing schema definition completely.' },
      {
        name: 'array_root',
        description: 'Invalid root schema type array instead of object.',
        inputSchema: { type: 'array' },
      },
    ]);
    expect(res.valid).toBe(false);
    expect(res.issues.some((i) => i.code === 'SCHEMA-MISSING')).toBe(true);
    expect(res.issues.some((i) => i.code === 'SCHEMA-INVALID-TYPE')).toBe(true);
  });
});

describe('offline security audit report exporter', () => {
  it('renders Markdown and zero-CDN XSS-safe HTML reports with schema and quarantine metrics', () => {
    const report = analyzeWorkspace({ mode: 'demo', paths: [path.resolve('examples/demo-workspace')] });
    const schemaReport = validateToolSchemas([
      {
        name: 'risky<script>alert(1)</script>',
        description: 'Test XSS escaping inside audit report output.',
        inputSchema: {
          type: 'object',
          properties: {
            command: { type: 'string' },
          },
        },
      },
    ]);

    const quarantineQueue = [
      {
        id: 'q1',
        createdAt: '2027-01-01T00:00:00.000Z',
        source: 'hub' as const,
        serverName: 'shell',
        toolName: 'exec',
        redactedArgs: { command: 'rm -rf /' },
        reason: 'Blocked',
        matchedRules: ['IMM003'],
        threatScore: 95,
        status: 'pending' as const,
      },
      {
        id: 'q2',
        createdAt: '2027-01-01T00:00:00.000Z',
        source: 'hub' as const,
        serverName: 'shell',
        toolName: 'exec',
        redactedArgs: {},
        reason: 'Immunized',
        matchedRules: ['IMM003'],
        threatScore: 95,
        status: 'immunized' as const,
      },
    ];

    const data = buildSecurityAuditData({
      report,
      quarantineQueue,
      blockedTraceCount: 3,
      schemaReport,
      generatedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(data.interceptions.blockedTraces).toBe(3);
    expect(data.interceptions.quarantinePending).toBe(1);
    expect(data.interceptions.quarantineImmunized).toBe(1);
    expect(data.schema.warningCount).toBeGreaterThan(0);

    const md = buildSecurityAuditMarkdown({
      report,
      quarantineQueue,
      blockedTraceCount: 3,
      schemaReport,
      generatedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(md).toContain('# SkillDeck Security Audit Report');
    expect(md).toContain('## 1. Skills Risk Distribution');
    expect(md).toContain('## 3. Redacted Secret Hits');
    expect(md).toContain('## 4. MCP Tool Schema Compliance');

    const html = buildSecurityAuditHtml({
      report,
      quarantineQueue,
      blockedTraceCount: 3,
      schemaReport,
      generatedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<svg');
    // Zero external CDN URLs
    expect(html).not.toMatch(/https?:\/\//i);
    // Strict XSS escaping
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
