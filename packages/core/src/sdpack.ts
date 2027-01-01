import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exportBundle } from './exporter.js';
import { detectSecretInValue } from './secrets.js';
import type { ExportTarget, McpServerRecord, SkillRecord } from './types.js';

export const SDPACK_SCHEMA = 'skilldeck.sdpack.v1' as const;

export interface SdpackFileEntry {
  path: string;
  bytes: number;
  sha256: string;
  content: string;
}

export interface SdpackManifestEntry {
  path: string;
  bytes: number;
  sha256: string;
}

export interface SdpackBundle {
  schema: typeof SDPACK_SCHEMA;
  packVersion: string;
  createdAt: string;
  target: ExportTarget;
  summary: {
    skillCount: number;
    mcpCount: number;
    fileCount: number;
    totalBytes: number;
    redactedSecretCount: number;
    healthScore?: number;
    immunityScore?: number;
  };
  manifest: {
    algorithm: 'sha256';
    entries: SdpackManifestEntry[];
    rootHash: string;
  };
  files: SdpackFileEntry[];
}

export interface SdpackIssue {
  code:
    | 'SDPACK-INVALID-SCHEMA'
    | 'SDPACK-UNSAFE-PATH'
    | 'SDPACK-DUPLICATE-PATH'
    | 'SDPACK-MANIFEST-MISSING'
    | 'SDPACK-MANIFEST-EXTRA'
    | 'SDPACK-SIZE-MISMATCH'
    | 'SDPACK-HASH-MISMATCH'
    | 'SDPACK-ROOT-HASH-MISMATCH'
    | 'SDPACK-SECRET-LEAK';
  severity: 'error' | 'warning';
  path?: string;
  message: string;
}

export interface SdpackVerifyResult {
  valid: boolean;
  schema: string | null;
  checkedFiles: number;
  rootHash: string | null;
  computedRootHash: string | null;
  errors: SdpackIssue[];
  warnings: SdpackIssue[];
}

export interface BuildSdpackInput {
  target?: ExportTarget;
  skills: SkillRecord[];
  mcpServers: McpServerRecord[];
  healthScore?: number;
  immunityScore?: number;
  createdAt?: string;
  packVersion?: string;
}

export function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function isSafeRelativePackPath(rawPath: string): boolean {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
  if (rawPath.includes('\0') || rawPath.includes('\\')) return false;
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) return false;
  const parts = rawPath.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return false;
  }
  return true;
}

export function computeSdpackRootHash(entries: SdpackManifestEntry[]): string {
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  const canonical = sorted.map((e) => `${e.path}\0${e.bytes}\0${e.sha256}`).join('\n');
  return sha256Hex(canonical);
}

/**
 * Builds a deterministic, secret-redacted `.sdpack` bundle with per-file SHA-256 hashes
 * and a canonical manifest `rootHash`.
 */
export function buildSdpack(input: BuildSdpackInput): SdpackBundle {
  const target: ExportTarget = input.target ?? 'portable-json';
  const exported = exportBundle(target, input.skills, input.mcpServers);
  const seen = new Set<string>();

  const files: SdpackFileEntry[] = exported.files
    .map((f) => {
      const normalized = f.relativePath.replaceAll('\\', '/');
      if (!isSafeRelativePackPath(normalized)) {
        throw new Error(`Unsafe bundle path rejected: ${f.relativePath}`);
      }
      if (seen.has(normalized)) {
        throw new Error(`Duplicate bundle path detected: ${normalized}`);
      }
      seen.add(normalized);
      const buf = Buffer.from(f.content, 'utf8');
      return {
        path: normalized,
        bytes: buf.byteLength,
        sha256: sha256Hex(buf),
        content: f.content,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));

  const entries: SdpackManifestEntry[] = files.map((f) => ({
    path: f.path,
    bytes: f.bytes,
    sha256: f.sha256,
  }));
  const rootHash = computeSdpackRootHash(entries);
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);

  return {
    schema: SDPACK_SCHEMA,
    packVersion: input.packVersion ?? '0.5.0',
    createdAt: input.createdAt ?? exported.generatedAt,
    target,
    summary: {
      skillCount: exported.skillCount,
      mcpCount: exported.mcpCount,
      fileCount: files.length,
      totalBytes,
      redactedSecretCount: exported.redactedSecretCount,
      healthScore: input.healthScore,
      immunityScore: input.immunityScore,
    },
    manifest: {
      algorithm: 'sha256',
      entries,
      rootHash,
    },
    files,
  };
}

/**
 * Verifies a parsed `.sdpack` bundle for schema integrity, path safety, per-file byte sizes,
 * per-file SHA-256 hashes, manifest rootHash, and residual unredacted secrets.
 */
export function verifySdpack(
  input: unknown,
  options: { strict?: boolean; scanSecrets?: boolean } = {},
): SdpackVerifyResult {
  const errors: SdpackIssue[] = [];
  const warnings: SdpackIssue[] = [];
  const scanSecrets = options.scanSecrets !== false;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      valid: false,
      schema: null,
      checkedFiles: 0,
      rootHash: null,
      computedRootHash: null,
      errors: [
        {
          code: 'SDPACK-INVALID-SCHEMA',
          severity: 'error',
          message: 'Bundle payload must be a JSON object.',
        },
      ],
      warnings: [],
    };
  }

  const obj = input as Record<string, unknown>;
  const schema = typeof obj.schema === 'string' ? obj.schema : null;
  if (schema !== SDPACK_SCHEMA) {
    errors.push({
      code: 'SDPACK-INVALID-SCHEMA',
      severity: 'error',
      message: `Expected schema "${SDPACK_SCHEMA}", got "${schema ?? 'missing'}".`,
    });
  }

  const manifest = obj.manifest && typeof obj.manifest === 'object' && !Array.isArray(obj.manifest)
    ? (obj.manifest as Record<string, unknown>)
    : null;
  const rawEntries = manifest && Array.isArray(manifest.entries) ? manifest.entries : null;
  const declaredRoot = manifest && typeof manifest.rootHash === 'string' ? manifest.rootHash : null;
  const rawFiles = Array.isArray(obj.files) ? obj.files : null;

  if (!manifest || manifest.algorithm !== 'sha256' || !rawEntries || !declaredRoot) {
    errors.push({
      code: 'SDPACK-INVALID-SCHEMA',
      severity: 'error',
      message: 'Manifest must declare algorithm "sha256", entries array, and rootHash string.',
    });
  }
  if (!rawFiles) {
    errors.push({
      code: 'SDPACK-INVALID-SCHEMA',
      severity: 'error',
      message: 'Bundle must include a files array.',
    });
  }

  const manifestMap = new Map<string, SdpackManifestEntry>();
  if (rawEntries) {
    for (const rawEntry of rawEntries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        errors.push({
          code: 'SDPACK-INVALID-SCHEMA',
          severity: 'error',
          message: 'Manifest entry must be an object with path, bytes, and sha256.',
        });
        continue;
      }
      const e = rawEntry as Record<string, unknown>;
      const entryPath = typeof e.path === 'string' ? e.path : '';
      if (!isSafeRelativePackPath(entryPath)) {
        errors.push({
          code: 'SDPACK-UNSAFE-PATH',
          severity: 'error',
          path: entryPath,
          message: `Unsafe manifest path: "${entryPath}".`,
        });
        continue;
      }
      if (manifestMap.has(entryPath)) {
        errors.push({
          code: 'SDPACK-DUPLICATE-PATH',
          severity: 'error',
          path: entryPath,
          message: `Duplicate manifest entry: "${entryPath}".`,
        });
        continue;
      }
      if (typeof e.bytes !== 'number' || !Number.isInteger(e.bytes) || e.bytes < 0 || typeof e.sha256 !== 'string') {
        errors.push({
          code: 'SDPACK-INVALID-SCHEMA',
          severity: 'error',
          path: entryPath,
          message: `Invalid bytes or sha256 metadata for manifest entry "${entryPath}".`,
        });
        continue;
      }
      manifestMap.set(entryPath, { path: entryPath, bytes: e.bytes, sha256: e.sha256 });
    }
  }

  const seenFiles = new Set<string>();
  const actualEntries: SdpackManifestEntry[] = [];
  if (rawFiles) {
    for (const rawFile of rawFiles) {
      if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
        errors.push({
          code: 'SDPACK-INVALID-SCHEMA',
          severity: 'error',
          message: 'File record must be an object.',
        });
        continue;
      }
      const f = rawFile as Record<string, unknown>;
      const filePath = typeof f.path === 'string' ? f.path : '';
      if (!isSafeRelativePackPath(filePath)) {
        errors.push({
          code: 'SDPACK-UNSAFE-PATH',
          severity: 'error',
          path: filePath,
          message: `Unsafe file path rejected: "${filePath}".`,
        });
        continue;
      }
      if (seenFiles.has(filePath)) {
        errors.push({
          code: 'SDPACK-DUPLICATE-PATH',
          severity: 'error',
          path: filePath,
          message: `Duplicate file entry: "${filePath}".`,
        });
        continue;
      }
      seenFiles.add(filePath);
      if (typeof f.content !== 'string') {
        errors.push({
          code: 'SDPACK-INVALID-SCHEMA',
          severity: 'error',
          path: filePath,
          message: `File "${filePath}" content must be a UTF-8 string.`,
        });
        continue;
      }

      const buf = Buffer.from(f.content, 'utf8');
      const actualBytes = buf.byteLength;
      const actualSha = sha256Hex(buf);
      actualEntries.push({ path: filePath, bytes: actualBytes, sha256: actualSha });

      if (typeof f.bytes === 'number' && f.bytes !== actualBytes) {
        errors.push({
          code: 'SDPACK-SIZE-MISMATCH',
          severity: 'error',
          path: filePath,
          message: `File "${filePath}" byte size mismatch (declared ${f.bytes}, actual ${actualBytes}).`,
        });
      }
      if (typeof f.sha256 === 'string' && f.sha256 !== actualSha) {
        errors.push({
          code: 'SDPACK-HASH-MISMATCH',
          severity: 'error',
          path: filePath,
          message: `File "${filePath}" content SHA-256 mismatch against file record.`,
        });
      }

      const expected = manifestMap.get(filePath);
      if (!expected) {
        errors.push({
          code: 'SDPACK-MANIFEST-EXTRA',
          severity: 'error',
          path: filePath,
          message: `File "${filePath}" is present in bundle but absent from manifest.`,
        });
      } else {
        if (expected.bytes !== actualBytes) {
          errors.push({
            code: 'SDPACK-SIZE-MISMATCH',
            severity: 'error',
            path: filePath,
            message: `Manifest byte size mismatch for "${filePath}" (manifest ${expected.bytes}, actual ${actualBytes}).`,
          });
        }
        if (expected.sha256 !== actualSha) {
          errors.push({
            code: 'SDPACK-HASH-MISMATCH',
            severity: 'error',
            path: filePath,
            message: `Manifest SHA-256 mismatch for "${filePath}".`,
          });
        }
      }

      if (scanSecrets) {
        const hit = detectSecretInValue(f.content);
        if (hit.matched) {
          warnings.push({
            code: 'SDPACK-SECRET-LEAK',
            severity: 'warning',
            path: filePath,
            message: `Potential unredacted secret (${hit.patternName}) detected inside "${filePath}".`,
          });
        }
      }
    }
  }

  for (const declaredPath of manifestMap.keys()) {
    if (!seenFiles.has(declaredPath)) {
      errors.push({
        code: 'SDPACK-MANIFEST-MISSING',
        severity: 'error',
        path: declaredPath,
        message: `Manifest entry "${declaredPath}" is missing from bundle files.`,
      });
    }
  }

  const computedRootHash = actualEntries.length > 0 ? computeSdpackRootHash(actualEntries) : null;
  if (declaredRoot && manifestMap.size > 0) {
    const manifestRoot = computeSdpackRootHash(Array.from(manifestMap.values()));
    if (manifestRoot !== declaredRoot || (computedRootHash !== null && computedRootHash !== declaredRoot)) {
      errors.push({
        code: 'SDPACK-ROOT-HASH-MISMATCH',
        severity: 'error',
        message: `Manifest rootHash mismatch (declared ${declaredRoot.slice(0, 12)}..., computed ${(computedRootHash ?? manifestRoot).slice(0, 12)}...).`,
      });
    }
  }

  const valid = errors.length === 0 && (!options.strict || warnings.length === 0);
  return {
    valid,
    schema,
    checkedFiles: seenFiles.size,
    rootHash: declaredRoot,
    computedRootHash,
    errors,
    warnings,
  };
}

export function writeSdpackFile(bundle: SdpackBundle, destPath: string): string {
  const resolved = path.resolve(destPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmp = path.join(path.dirname(resolved), `.${path.basename(resolved)}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, resolved);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
  return resolved;
}

export function readAndVerifySdpackFile(
  filePath: string,
  options: { strict?: boolean; scanSecrets?: boolean } = {},
): SdpackVerifyResult {
  const resolved = path.resolve(filePath);
  const raw = fs.readFileSync(resolved, 'utf8').replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      valid: false,
      schema: null,
      checkedFiles: 0,
      rootHash: null,
      computedRootHash: null,
      errors: [
        {
          code: 'SDPACK-INVALID-SCHEMA',
          severity: 'error',
          message: `Invalid JSON in .sdpack file: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
      warnings: [],
    };
  }
  return verifySdpack(parsed, options);
}
