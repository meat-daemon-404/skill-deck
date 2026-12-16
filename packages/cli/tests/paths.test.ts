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

describe('CLI Markdown export', () => {
  beforeAll(() => {
    const source = path.join(cwd, 'sample');
    fs.mkdirSync(source);
    fs.writeFileSync(
      path.join(source, 'SKILL.md'),
      '---\nname: sample\ndescription: Formatting test.\n---\n\n    # Example\n    apples: 3\n',
    );
  });

  it.each([
    ['claude-code', '.claude/skills/sample/SKILL.md'],
    ['cursor', '.cursor/rules/sample.mdc'],
    ['gemini-cli', '.gemini/skills/sample/SKILL.md'],
    ['antigravity', 'skills/sample/SKILL.md'],
  ])('keeps a leading indented code block in %s', (target, file) => {
    const dest = path.join(cwd, 'formatted', target);
    const result = run('export', '--path=sample', '--target', target, '--out', dest);
    expect(result.status).toBe(0);
    expect(fs.readFileSync(path.join(dest, file), 'utf8')).toContain('\n\n    # Example\n    apples: 3\n');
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

describe('CLI startup token budget', () => {
  beforeAll(() => writeSkill(cwd, 'budget-test'));
  it.each([
    ['--limit'], ['--limit='], ['--limit=   '], ['--limit', 'abc'],
    ['--limit=-1'], ['--limit=0'], ['--limit=0.5'], ['--limit=Infinity'], ['--limit=9007199254740992'],
  ].map(args => ({ args })))('rejects invalid token limits: $args', ({ args }) => {
    const result = run('budget', '--json', '--path', 'budget-test', ...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--limit requires a positive whole number of tokens');
  });
  it('uses a valid custom value and retains the default when absent', () => {
    for (const [args, limit] of [[['--limit', '32'], 32], [[], 12000]] as const) {
      const result = run('budget', '--json', '--path', 'budget-test', ...args);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).recommendedStartupLimit).toBe(limit);
    }
  });
  it('reports over-budget utilization without truncating it or overflowing the bar', () => {
    const args = ['--path', 'budget-test', '--limit', '1'];
    const result = run('budget', ...args, '--json');
    expect(result.status).toBe(0);
    const budget = JSON.parse(result.stdout);
    expect(budget.recommendedStartupLimit).toBe(1);
    expect(budget.startupUtilizationPct).toBe(budget.totalAlwaysOnTokens * 100);
    expect(budget.startupUtilizationPct).toBeGreaterThan(999);

    const scan = run('scan', ...args, '--json');
    expect(scan.status).toBe(0);
    expect(JSON.parse(scan.stdout).budget).toEqual(budget);

    const rendered = run('budget', ...args);
    expect(rendered.status).toBe(0);
    expect(rendered.stdout).toContain(`(${budget.startupUtilizationPct}%)`);
    expect(rendered.stdout.match(/[█░]+/g)).toEqual(['█'.repeat(32)]);
  });

  it('keeps utilization a finite number at the largest supported limit', () => {
    const limit = Number.MAX_SAFE_INTEGER;
    const result = run('budget', '--path', 'budget-test', '--limit', String(limit), '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      recommendedStartupLimit: limit,
      startupUtilizationPct: 0,
    });
  });

  it('still prints help without a limit value', () => {
    const result = run('budget', '--limit', '--help');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('USAGE');
  });
});

describe('CLI conflict threshold', () => {
  const args = ['conflicts', '--path=threshold-fixture', '--json'];

  beforeAll(() => {
    const skills = [
      ['fruit-grower', 'Orchard strawberry kiwi melon kiwi raspberry harvest'],
      ['fruit-picker', 'Raspberry kiwi mango orchard blueberry tending'],
      ['field-geology', 'Quartz geology carbon tectonics sandstone seismometer'],
    ];
    for (const [name, description] of skills) {
      const parent = path.join(cwd, 'threshold-fixture');
      writeSkill(parent, name);
      const skill = path.join(parent, name, 'SKILL.md');
      fs.writeFileSync(skill, fs.readFileSync(skill, 'utf8').replace('Test fixture.', description));
    }
  });

  const invalid = [
    ['--threshold'], ['--threshold='], ['--threshold', '   '],
    ['--threshold', 'abc'], ['--threshold=NaN'], ['--threshold=Infinity'], ['--threshold=1e309'],
  ];
  it.each(invalid.map((threshold) => ({ threshold })))('rejects invalid thresholds: $threshold', ({ threshold }) => {
    const result = run(...args, ...threshold);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--threshold requires a finite number');
  });

  it('keeps the default, fractional and zero threshold semantics', () => {
    for (const [extra, expected] of [
      [[], 1],
      [['--threshold', '0.24'], 1],
      [['--threshold=0'], 3],
    ] as const) {
      const result = run(...args, ...extra);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toHaveLength(expected);
    }
  });

  it('keeps help available for an incomplete flag', () => {
    const result = run(...args, '--threshold', '--help');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('USAGE');
  });
});

describe('CLI route literal skill names', () => {
  const catalog = path.join(cwd, 'name-routing');

  beforeAll(() => {
    const examples = [
      ['art', 'Sketch brush canvas ceramics.'],
      ['git', 'Repository branching checkout.'],
      ['asset-tool', 'Render animated stickers.'],
      ['pixel_grid', 'Position points on squares.'],
    ] as const;
    for (const [name, description] of examples) {
      const skill = path.join(catalog, name);
      fs.mkdirSync(skill, { recursive: true });
      fs.writeFileSync(path.join(skill, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${description}\n---\n\nSynthetic offline fixture.\n`);
    }
  });

  it.each(['start', 'digital', 'git2'])('does not directly route a name fragment: %s', (prompt) => {
    const result = run('route', prompt, '--path', catalog, '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ matches: [], projectedActivatedTokens: 0 });
  });

  it.each([
    { prompt: 'αart', name: 'art', upperBound: 0.80 },
    { prompt: 'pre_git_suffix', name: 'git', upperBound: 0.40 },
  ])('keeps only token overlap for $prompt', ({ prompt, name, upperBound }) => {
    const result = run('route', prompt, '--path', catalog, '--json');
    expect(result.status).toBe(0);
    const match = JSON.parse(result.stdout).matches[0];
    expect(match.skillName).toBe(name);
    expect(match.score).toBeLessThan(upperBound);
  });

  it.each([
    ['try ART!', 'art'], ['请用git查看', 'git'], ['「Git」', 'git'],
    ['run asset-tool', 'asset-tool'], ['run asset tool', 'asset-tool'],
    ['open pixel_grid', 'pixel_grid'], ['open pixel grid', 'pixel_grid'],
  ])('still routes an explicit literal name: %s', (prompt, name) => {
    const result = run('route', prompt, '--path', catalog, '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).matches[0]).toMatchObject({ skillName: name, confidence: 'high' });
  });
});

describe('CLI export --target', () => {
  const args = ['export', '--path=formats'];

  beforeAll(() => {
    writeSkill(path.join(cwd, 'formats'), 'alpha');
    writeSkill(path.join(cwd, 'formats'), 'beta');
  });

  it('does not replace a portable archive when a different format is misspelled', () => {
    const out = '--out=format-archive';
    expect(run(...args, '--target=portable-json', out).status).toBe(0);
    const file = path.join(cwd, 'format-archive', 'skilldeck-bundle.json');
    const previous = fs.readFileSync(file, 'utf8');
    expect(JSON.parse(previous).skills).toHaveLength(2);

    const result = run('export', '--path=formats/alpha', '--target', 'cursro', out, '--json');
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--target');
    expect(result.stderr).toContain('cursor');
    expect(fs.readFileSync(file, 'utf8')).toBe(previous);
  });

  const invalidTargets = [
    ['--target'],
    ['--target', ''],
    ['--target='],
    ['--target=  '],
    ['--target', '--target=cursor'],
    ['--target=cursro', '--target=cursor'],
    ['--target=cursor', '--target=unknown'],
  ].map((target) => ({ target }));

  it.each(invalidTargets)('rejects every invalid format before writing: $target', ({ target }) => {
    const result = run(...args, '--out=no-format', ...target);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('--target');
    expect(fs.existsSync(path.join(cwd, 'no-format'))).toBe(false);
  });

  it('rejects an unsupported preview but keeps help, the default and valid repeats', () => {
    const invalid = run(...args, '--target=cursro', '--json');
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toBe('');
    expect(run(...args, '--target', '-h').stdout).toContain('USAGE');
    expect(JSON.parse(run(...args, '--json').stdout).target).toBe('claude-code');
    const last = run(...args, '--target=portable-json', '--target', 'cursor', '--json');
    expect(JSON.parse(last.stdout).target).toBe('cursor');
  });
});
