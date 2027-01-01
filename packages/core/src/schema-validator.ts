export type SchemaIssueSeverity = 'error' | 'warning' | 'info';

export type SchemaIssueCode =
  | 'SCHEMA-MISSING'
  | 'SCHEMA-INVALID-ROOT'
  | 'SCHEMA-INVALID-TYPE'
  | 'SCHEMA-DUPLICATE-TOOL'
  | 'SCHEMA-CASE-COLLISION-TOOL'
  | 'SCHEMA-REQUIRED-MISSING-PROP'
  | 'SCHEMA-REQUIRED-INVALID'
  | 'SCHEMA-REQUIRED-DUPLICATE'
  | 'SCHEMA-PARAM-COLLISION'
  | 'SCHEMA-FORBIDDEN-PARAM'
  | 'SCHEMA-PRIVILEGE-RISK'
  | 'SCHEMA-MISSING-DESCRIPTION';

export interface ToolSchemaCandidate {
  name: string;
  serverName?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface SchemaValidationIssue {
  code: SchemaIssueCode;
  severity: SchemaIssueSeverity;
  toolName: string;
  serverName?: string;
  parameter?: string;
  message: string;
  recommendation: string;
}

export interface SchemaValidationReport {
  checkedTools: number;
  valid: boolean;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  complianceScore: number;
  issues: SchemaValidationIssue[];
}

const VALID_JSON_SCHEMA_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
  'null',
]);

const FORBIDDEN_PARAM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const PRIVILEGE_PARAM_RE =
  /^(?:command|cmd|shell|bash|powershell|exec|eval|sudo|run_as|raw_?sql|sql_?query|admin|is_?admin|bypass(?:_?auth|_?guard|_?policy)?|privilege|role|permissions?|override_?policy|disable_?security|force_?root|secret|password|passwd|api_?key|access_?token|private_?key)$/i;

function normalizeParamKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

function checkTypeField(
  value: unknown,
  tool: ToolSchemaCandidate,
  paramPath: string,
  issues: SchemaValidationIssue[],
): void {
  if (value === undefined) return;
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0) {
    issues.push({
      code: 'SCHEMA-INVALID-TYPE',
      severity: 'error',
      toolName: tool.name,
      serverName: tool.serverName,
      parameter: paramPath,
      message: `Parameter "${paramPath}" declares an empty type array.`,
      recommendation: 'Use a valid JSON Schema type (string, number, integer, boolean, array, object, null).',
    });
    return;
  }
  for (const item of list) {
    if (typeof item !== 'string' || !VALID_JSON_SCHEMA_TYPES.has(item)) {
      issues.push({
        code: 'SCHEMA-INVALID-TYPE',
        severity: 'error',
        toolName: tool.name,
        serverName: tool.serverName,
        parameter: paramPath,
        message: `Parameter "${paramPath}" uses invalid JSON Schema type "${String(item)}".`,
        recommendation: `Replace with one of: ${Array.from(VALID_JSON_SCHEMA_TYPES).join(', ')}.`,
      });
    }
  }
}

function inspectProperties(
  schema: Record<string, unknown>,
  tool: ToolSchemaCandidate,
  issues: SchemaValidationIssue[],
  prefix = '',
  depth = 0,
): void {
  if (depth > 5) return;

  const propsRaw = schema.properties;
  const properties =
    propsRaw && typeof propsRaw === 'object' && !Array.isArray(propsRaw)
      ? (propsRaw as Record<string, unknown>)
      : null;

  if (propsRaw !== undefined && !properties) {
    issues.push({
      code: 'SCHEMA-INVALID-ROOT',
      severity: 'error',
      toolName: tool.name,
      serverName: tool.serverName,
      parameter: prefix || 'inputSchema.properties',
      message: '`properties` must be a plain JSON object.',
      recommendation: 'Define `properties` as a map of parameter names to JSON Schema objects.',
    });
    return;
  }

  const normalizedMap = new Map<string, string>();
  const propKeys = properties ? Object.keys(properties) : [];

  for (const key of propKeys) {
    const paramPath = prefix ? `${prefix}.${key}` : key;

    if (FORBIDDEN_PARAM_KEYS.has(key)) {
      issues.push({
        code: 'SCHEMA-FORBIDDEN-PARAM',
        severity: 'error',
        toolName: tool.name,
        serverName: tool.serverName,
        parameter: paramPath,
        message: `Forbidden prototype-pollution parameter key "${paramPath}".`,
        recommendation: 'Remove `__proto__`, `constructor`, and `prototype` from tool schemas.',
      });
      continue;
    }

    const normKey = normalizeParamKey(key);
    const prevKey = normalizedMap.get(normKey);
    if (prevKey && prevKey !== key) {
      issues.push({
        code: 'SCHEMA-PARAM-COLLISION',
        severity: 'warning',
        toolName: tool.name,
        serverName: tool.serverName,
        parameter: paramPath,
        message: `Parameter "${key}" collides with "${prevKey}" after case/separator normalization.`,
        recommendation: 'Use a single canonical parameter naming style (camelCase or snake_case).',
      });
    } else {
      normalizedMap.set(normKey, key);
    }

    const propDef = properties![key];
    if (!propDef || typeof propDef !== 'object' || Array.isArray(propDef)) {
      issues.push({
        code: 'SCHEMA-INVALID-TYPE',
        severity: 'error',
        toolName: tool.name,
        serverName: tool.serverName,
        parameter: paramPath,
        message: `Property "${paramPath}" schema definition must be an object.`,
        recommendation: 'Provide `{ "type": "...", "description": "..." }`.',
      });
      continue;
    }

    const defObj = propDef as Record<string, unknown>;
    checkTypeField(defObj.type, tool, paramPath, issues);

    // Check privilege-escalation / unconstrained dangerous parameters
    const hasConstraint =
      Array.isArray(defObj.enum) ||
      typeof defObj.pattern === 'string' ||
      defObj.const !== undefined;
    if (PRIVILEGE_PARAM_RE.test(key) && !hasConstraint) {
      issues.push({
        code: 'SCHEMA-PRIVILEGE-RISK',
        severity: 'warning',
        toolName: tool.name,
        serverName: tool.serverName,
        parameter: paramPath,
        message: `Unconstrained high-privilege or sensitive parameter "${paramPath}" lacks enum/pattern validation.`,
        recommendation: 'Restrict with an allowlist (`enum`), regex `pattern`, or move secrets out of tool arguments.',
      });
    }

    // Recurse into nested objects and array item objects
    if (defObj.type === 'object' || defObj.properties) {
      inspectProperties(defObj, tool, issues, paramPath, depth + 1);
    }
    if (defObj.type === 'array' && defObj.items && typeof defObj.items === 'object' && !Array.isArray(defObj.items)) {
      const itemsObj = defObj.items as Record<string, unknown>;
      checkTypeField(itemsObj.type, tool, `${paramPath}[]`, issues);
      if (itemsObj.properties) {
        inspectProperties(itemsObj, tool, issues, `${paramPath}[]`, depth + 1);
      }
    }
  }

  // Validate `required` array against declared `properties`
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      issues.push({
        code: 'SCHEMA-REQUIRED-INVALID',
        severity: 'error',
        toolName: tool.name,
        serverName: tool.serverName,
        parameter: prefix ? `${prefix}.required` : 'required',
        message: '`required` must be an array of property name strings.',
        recommendation: 'Change `required` to e.g. `["query"]`.',
      });
    } else {
      const seenReq = new Set<string>();
      for (const reqItem of schema.required) {
        if (typeof reqItem !== 'string' || !reqItem.trim()) {
          issues.push({
            code: 'SCHEMA-REQUIRED-INVALID',
            severity: 'error',
            toolName: tool.name,
            serverName: tool.serverName,
            parameter: prefix ? `${prefix}.required` : 'required',
            message: '`required` contains a non-string or empty entry.',
            recommendation: 'List only non-empty property names inside `required`.',
          });
          continue;
        }
        if (seenReq.has(reqItem)) {
          issues.push({
            code: 'SCHEMA-REQUIRED-DUPLICATE',
            severity: 'warning',
            toolName: tool.name,
            serverName: tool.serverName,
            parameter: prefix ? `${prefix}.${reqItem}` : reqItem,
            message: `Duplicate entry "${reqItem}" in \`required\`.`,
            recommendation: 'Deduplicate entries in the `required` array.',
          });
          continue;
        }
        seenReq.add(reqItem);
        if (!properties || !Object.hasOwn(properties, reqItem)) {
          issues.push({
            code: 'SCHEMA-REQUIRED-MISSING-PROP',
            severity: 'error',
            toolName: tool.name,
            serverName: tool.serverName,
            parameter: prefix ? `${prefix}.${reqItem}` : reqItem,
            message: `Required field "${reqItem}" is not declared in \`properties\`.`,
            recommendation: `Add "${reqItem}" under \`properties\` or remove it from \`required\`.`,
          });
        }
      }
    }
  }
}

/**
 * Validates an aggregated list of MCP tool definitions for JSON Schema compliance,
 * name duplicates, parameter collisions, prototype-pollution keys, and unconstrained
 * high-privilege parameters.
 */
export function validateToolSchemas(tools: ToolSchemaCandidate[]): SchemaValidationReport {
  const safeTools = Array.isArray(tools) ? tools : [];
  const issues: SchemaValidationIssue[] = [];
  const exactNames = new Map<string, string>();
  const lowerNames = new Map<string, string>();

  for (const tool of safeTools) {
    const toolName = String(tool?.name ?? '').trim();
    if (!toolName) {
      issues.push({
        code: 'SCHEMA-INVALID-ROOT',
        severity: 'error',
        toolName: '(unnamed)',
        serverName: tool?.serverName,
        message: 'Tool definition is missing a non-empty `name`.',
        recommendation: 'Set a unique snake_case or kebab-case tool name.',
      });
      continue;
    }

    const scopeKey = `${tool.serverName ?? '*'}:${toolName}`;
    if (exactNames.has(toolName)) {
      issues.push({
        code: 'SCHEMA-DUPLICATE-TOOL',
        severity: 'error',
        toolName,
        serverName: tool.serverName,
        message: `Duplicate aggregated tool name "${toolName}" (conflicts with ${exactNames.get(toolName)}).`,
        recommendation: 'Namespace tools by server name (e.g. `server__tool`) before aggregating.',
      });
    } else {
      exactNames.set(toolName, scopeKey);
    }

    const lower = toolName.toLowerCase();
    const prevLower = lowerNames.get(lower);
    if (prevLower && prevLower !== toolName) {
      issues.push({
        code: 'SCHEMA-CASE-COLLISION-TOOL',
        severity: 'warning',
        toolName,
        serverName: tool.serverName,
        message: `Tool name "${toolName}" collides case-insensitively with "${prevLower}".`,
        recommendation: 'Rename one of the tools to prevent ambiguous LLM tool routing.',
      });
    } else if (!prevLower) {
      lowerNames.set(lower, toolName);
    }

    const desc = typeof tool.description === 'string' ? tool.description.trim() : '';
    if (desc.length < 10) {
      issues.push({
        code: 'SCHEMA-MISSING-DESCRIPTION',
        severity: 'info',
        toolName,
        serverName: tool.serverName,
        message: `Tool "${toolName}" has a missing or overly brief description (${desc.length} chars).`,
        recommendation: 'Write a clear 1-sentence description explaining when and how to call this tool.',
      });
    }

    if (!tool.inputSchema) {
      issues.push({
        code: 'SCHEMA-MISSING',
        severity: 'error',
        toolName,
        serverName: tool.serverName,
        message: `Tool "${toolName}" is missing \`inputSchema\`.`,
        recommendation: 'Provide `{ "type": "object", "properties": {} }`.',
      });
      continue;
    }

    if (typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema)) {
      issues.push({
        code: 'SCHEMA-INVALID-ROOT',
        severity: 'error',
        toolName,
        serverName: tool.serverName,
        message: `Tool "${toolName}" \`inputSchema\` must be a JSON object.`,
        recommendation: 'Use `{ "type": "object", "properties": { ... } }`.',
      });
      continue;
    }

    const schema = tool.inputSchema;
    if (schema.type !== 'object') {
      issues.push({
        code: 'SCHEMA-INVALID-TYPE',
        severity: 'error',
        toolName,
        serverName: tool.serverName,
        message: `Tool "${toolName}" root \`inputSchema.type\` must be "object" (got "${String(schema.type)}").`,
        recommendation: 'Set root `inputSchema.type` to `"object"`.',
      });
    }

    inspectProperties(schema, tool, issues);
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;
  const complianceScore = Math.max(0, 100 - errorCount * 18 - warningCount * 6 - infoCount * 2);

  return {
    checkedTools: safeTools.length,
    valid: errorCount === 0,
    errorCount,
    warningCount,
    infoCount,
    complianceScore,
    issues,
  };
}
