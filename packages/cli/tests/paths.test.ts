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

describe('CLI --path', () => {
  beforeAll(() => {
    writeSkill(path.join(home, '.claude', 'skills'), 'home-only');
    writeSkill(cwd, 'cwd-only');
    writeSkill(path.join(cwd, 'first'), 'alpha');
    writeSkill(path.join(cwd, 'second path'), 'beta');
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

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
