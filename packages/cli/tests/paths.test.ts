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

describe('CLI export writes', () => {
  it.each(['selected-root', 'missing-child'])('accepts a directory alias in --out: %s', (kind) => {
    const source = path.join(cwd, `${kind}-source`);
    const actual = path.join(cwd, `${kind}-actual`);
    const alias = path.join(cwd, `${kind}-alias`);
    const tail = kind === 'selected-root' ? '' : 'new/bundle';
    writeSkill(source, 'alpha');
    fs.mkdirSync(actual);
    fs.symlinkSync(actual, alias, 'junction');
    const result = run('export', '--path', source, '--out', path.join(alias, tail), '--target=antigravity');
    expect(result.status).toBe(0);
    expect(fs.lstatSync(alias).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(path.join(actual, tail)).sort()).toEqual(['plugin.json', 'skills']);
    expect(fs.readFileSync(path.join(actual, tail, 'skills', 'alpha', 'SKILL.md'), 'utf8')).toContain('Example.');
  });

  it('does not follow links inside the generated bundle', () => {
    const source = path.join(cwd, 'linked-source');
    const out = path.join(cwd, 'linked-output');
    const other = path.join(cwd, 'linked-folder');
    writeSkill(source, 'alpha');
    fs.mkdirSync(out);
    fs.mkdirSync(other);
    fs.symlinkSync(other, path.join(out, 'skills'), 'junction');
    const result = run('export', '--path', source, '--out', out, '--target=antigravity');
    expect(result.status).toBe(1);
    expect(fs.readdirSync(other)).toEqual([]);
    expect(fs.readdirSync(out)).toEqual(['skills']);
  });

  it('keeps the previous plugin intact when a later skill path is a directory', () => {
    const source = path.join(cwd, 'plugin-source');
    const out = path.join(cwd, 'plugin-output');
    const args = ['export', '--path', source, '--out', out, '--target=antigravity', '--json'];
    writeSkill(source, 'alpha');
    expect(run(...args).status).toBe(0);
    const manifest = path.join(out, 'plugin.json');
    const alpha = path.join(out, 'skills', 'alpha', 'SKILL.md');
    const original = [fs.readFileSync(manifest), fs.readFileSync(alpha)];

    fs.appendFileSync(path.join(source, 'alpha', 'SKILL.md'), 'Revised alpha.\n');
    writeSkill(source, 'beta');
    const blocked = path.join(out, 'skills', 'beta', 'SKILL.md');
    fs.mkdirSync(blocked, { recursive: true });
    fs.writeFileSync(path.join(blocked, 'note'), 'Keep me.');
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('beta');
    expect([fs.readFileSync(manifest), fs.readFileSync(alpha)]).toEqual(original);
    expect(fs.readFileSync(path.join(blocked, 'note'), 'utf8')).toBe('Keep me.');
    expect(fs.readdirSync(out).sort()).toEqual(['plugin.json', 'skills']);
  });

  it('leaves no partial files when a later parent is not a directory', () => {
    const source = path.join(cwd, 'blocked-source');
    const out = path.join(cwd, 'blocked-output');
    writeSkill(source, 'alpha');
    writeSkill(source, 'beta');
    fs.mkdirSync(path.join(out, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(out, 'skills', 'beta'), 'Existing file.');
    const result = run('export', '--path', source, '--out', out, '--target=antigravity');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(fs.readdirSync(out)).toEqual(['skills']);
    expect(fs.readdirSync(path.join(out, 'skills'))).toEqual(['beta']);
    expect(fs.readFileSync(path.join(out, 'skills', 'beta'), 'utf8')).toBe('Existing file.');
  });

  it('rolls back replaced and newly added files when publishing the manifest fails', () => {
    const source = path.join(cwd, 'retry-source');
    const out = path.join(cwd, 'retry-output');
    const args = ['export', '--path', source, '--out', out, '--target=antigravity'];
    writeSkill(source, 'alpha');
    expect(run(...args).status).toBe(0);
    const alpha = path.join(out, 'skills', 'alpha', 'SKILL.md');
    const manifest = path.join(out, 'plugin.json');
    if (process.platform !== 'win32') fs.chmodSync(alpha, 0o660);
    const previous = [fs.readFileSync(alpha), fs.readFileSync(manifest)];
    fs.appendFileSync(path.join(source, 'alpha', 'SKILL.md'), 'Updated.\n');
    writeSkill(source, 'beta');

    // A one-off local I/O fault after both skills are visible, in this child only.
    const fault = path.join(root, 'busy-manifest.mjs');
    fs.writeFileSync(fault, `
      import fs from 'node:fs';
      import path from 'node:path';
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (path.basename(to) === 'plugin.json' &&
            fs.existsSync(path.join(path.dirname(to), 'skills', 'beta', 'SKILL.md'))) {
          throw new Error('Manifest busy');
        }
        return rename(from, to);
      };
    `);
    const result = spawnSync(process.execPath, ['--import', fault, cli, ...args], {
      cwd,
      env: { HOME: home, USERPROFILE: home, NO_COLOR: '1' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Manifest busy');
    expect([fs.readFileSync(alpha), fs.readFileSync(manifest)]).toEqual(previous);
    expect(fs.readdirSync(path.join(out, 'skills'))).toEqual(['alpha']);
    expect(fs.readdirSync(out).sort()).toEqual(['plugin.json', 'skills']);

    expect(run(...args).status).toBe(0);
    expect(fs.readFileSync(alpha, 'utf8')).toContain('Updated.');
    if (process.platform !== 'win32') expect(fs.statSync(alpha).mode & 0o777).toBe(0o660);
    expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).skills).toHaveLength(2);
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
