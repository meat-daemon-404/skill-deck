import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skilldeck-paths-'));
const home = path.join(root, 'home');
const cwd = path.join(root, 'work');

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env: { HOME: home, USERPROFILE: home, NO_COLOR: '1' },
    encoding: 'utf8',
  });
}

function writeSkill(parent: string, name: string) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Test fixture.\n---\nExample.\n`);
}

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('CLI --path', () => {
  beforeAll(() => {
    writeSkill(path.join(home, '.claude', 'skills'), 'home-only');
    writeSkill(cwd, 'cwd-only');
    writeSkill(path.join(cwd, 'first'), 'alpha');
    writeSkill(path.join(cwd, 'second path'), 'beta');
  });

  const invalidPaths = [
    ['--path'],
    ['--path', '--json'],
    ['--path', ''],
    ['--path='],
    ['--path=   '],
    ['--path', 'first', '--path'],
    ['--path=', '--path', 'first'],
  ].map((args) => ({ args }));

  it.each(invalidPaths)('rejects missing or blank paths: $args', ({ args }) => {
    const result = run('scan', ...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--path');
  });

  it.each(['--help', '-h'])('can still show %s for an incomplete command', (help) => {
    const result = run('scan', '--path', help);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('USAGE');
  });

  it('does not export local skills when a path is missing', () => {
    const result = run('export', '--path', '--out', 'bundle');
    expect(result.status).toBe(1);
    expect(fs.existsSync(path.join(cwd, 'bundle'))).toBe(false);
  });

  it('keeps the previous bundle when one requested source no longer exists', () => {
    const args = ['export', '--path=first', '--target=portable-json', '--out=archive', '--json'];
    expect(run(...args, '--path', 'second path').status).toBe(0);
    const archive = path.join(cwd, 'archive', 'skilldeck-bundle.json');
    const previous = fs.readFileSync(archive, 'utf8');
    expect(JSON.parse(previous).skills).toHaveLength(2);

    const result = run(...args, '--path', 'unavailable');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--path');
    expect(result.stderr).toContain('unavailable');
    expect(fs.readFileSync(archive, 'utf8')).toBe(previous);
  });

  it('does not create an empty plugin for a nonexistent input', () => {
    const result = run('export', '--path=absent', '--target=antigravity', '--out=plugin');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(fs.existsSync(path.join(cwd, 'plugin'))).toBe(false);
  });

  it('rejects incomplete previews even if a later source exists', () => {
    const result = run('export', '--path=unavailable', '--path=first', '--json');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('unavailable');
  });

  it('does not require every optional default directory for export', () => {
    const result = run('export', '--target=portable-json', '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).skillCount).toBe(1);
  });

  it('keeps both path syntaxes and scans only the specified skills', () => {
    const result = run('scan', '--path', 'first', '--path=second path', '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      mode: 'custom',
      skills: [{ name: 'alpha' }, { name: 'beta' }],
    });
  });

  it('still defaults to local skills when --path is omitted', () => {
    const result = run('scan', '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      mode: 'local',
      skills: [{ name: 'home-only' }],
    });
  });
});

describe('CLI export --out', () => {
  const args = ['export', '--path=source', '--target=portable-json'];
  const filename = 'skilldeck-bundle.json';

  beforeAll(() => {
    writeSkill(path.join(cwd, 'source'), 'example');
  });

  const invalidOutputs = [
    ['--out'],
    ['--out', '--json'],
    ['--out', ''],
    ['--out='],
    ['--out', '   '],
    ['--out=\t'],
    ['--out=unwanted', '--out'],
    ['--out', '--out', 'unwanted'],
    ['--out=', '--out=unwanted', '--json'],
  ].map((out) => ({ out }));

  it.each(invalidOutputs)('rejects any missing or blank destination: $out', ({ out }) => {
    const result = run(...args, ...out);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--out');
    expect(fs.existsSync(path.join(cwd, 'unwanted'))).toBe(false);
    expect(fs.existsSync(path.join(cwd, filename))).toBe(false);
  });

  it.each(['--help', '-h'])('keeps %s available with an incomplete --out', (help) => {
    const result = run(...args, '--out', help);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('USAGE');
  });

  it('allows a summary or JSON preview when --out is omitted', () => {
    const summary = run(...args);
    expect(summary.status).toBe(0);
    expect(summary.stdout).toContain('portable-json');
    const preview = run(...args, '--json');
    expect(preview.status).toBe(0);
    expect(JSON.parse(preview.stdout).files).toMatchObject([{ relativePath: filename }]);
    expect(fs.existsSync(path.join(cwd, filename))).toBe(false);
  });

  it('keeps the last destination when all supplied values are valid', () => {
    const result = run(...args, '--out=unused', '--out', 'final folder');
    expect(result.status).toBe(0);
    expect(fs.existsSync(path.join(cwd, 'unused'))).toBe(false);
    expect(fs.existsSync(path.join(cwd, 'final folder', filename))).toBe(true);
  });
});

describe('CLI export output collisions', () => {
  beforeAll(() => {
    writeSkill(path.join(cwd, 'left'), 'shared');
    writeSkill(path.join(cwd, 'right'), 'shared');
    fs.appendFileSync(path.join(cwd, 'right', 'shared', 'SKILL.md'), 'Other source.\n');
  });

  it.each(['claude-code', 'cursor', 'gemini-cli', 'antigravity'])(
    'rejects colliding %s paths before writing any file',
    (target) => {
      const dest = path.join(cwd, target);
      const result = run('export', '--path', 'left', '--path', 'right', '--target', target, '--out', dest, '--json');
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('shared');
      expect(result.stderr).toContain('portable-json');
      expect(fs.existsSync(dest)).toBe(false);
    },
  );

  it('preserves an existing file on a normalized-name collision', () => {
    writeSkill(path.join(cwd, 'case'), 'Shared');
    const dest = path.join(cwd, 'existing', '.cursor', 'rules', 'shared.mdc');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, 'Previous export.');
    const result = run('export', '--path=case', '--path=right', '--target=cursor', '--out=existing');
    expect(result.status).toBe(1);
    expect(fs.readFileSync(dest, 'utf8')).toBe('Previous export.');
  });

  it('keeps both sources in a portable bundle and in JSON-only preview', () => {
    const args = ['export', '--path', 'left', '--path', 'right', '--json'];
    const preview = run(...args);
    expect(preview.status).toBe(0);
    expect(JSON.parse(preview.stdout).files).toHaveLength(2);
    const result = run(...args, '--out', 'portable', '--target', 'portable-json');
    expect(result.status).toBe(0);
    const bundle = JSON.parse(fs.readFileSync(path.join(cwd, 'portable', 'skilldeck-bundle.json'), 'utf8'));
    expect(bundle.skills).toHaveLength(2);
    expect(new Set(bundle.skills.map((s: { body: string }) => s.body)).size).toBe(2);
  });

  it('still writes distinct paths to disk', () => {
    writeSkill(path.join(cwd, 'distinct'), 'other');
    const result = run('export', '--path=left', '--path=distinct', '--target=cursor', '--out=unique');
    expect(result.status).toBe(0);
    expect(fs.readdirSync(path.join(cwd, 'unique', '.cursor', 'rules')).sort()).toEqual(['other.mdc', 'shared.mdc']);
  });
});
