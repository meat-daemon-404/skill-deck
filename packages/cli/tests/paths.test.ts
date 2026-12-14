import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

describe('CLI export input overlap', () => {
  it.each(['antigravity', 'claude-code', 'gemini-cli', 'cursor'])(
    'explains a nested %s output that was picked up by --path',
    (target) => {
      const root = path.join(cwd, 'nested-' + target);
      const out = path.join(root, 'bundle');
      writeSkill(path.join(root, 'original'), 'alpha');
      const args = ['export', '--path', root, '--target', target, '--out', out, '--json'];
      expect(run(...args).status).toBe(0);

      const again = run(...args);
      expect(again.status).toBe(1);
      expect(again.stdout).toBe('');
      expect(again.stderr).toContain('scanned input');
      expect(again.stderr).toContain('--path');
      expect(again.stderr).toContain('--out');
      const preview = run('export', '--path', root, '--target', target, '--json');
      expect(JSON.parse(preview.stdout).skillCount).toBe(2);
    },
  );

  it('keeps an edited skill and the manifest intact even without a duplicate name', () => {
    const root = path.join(cwd, 'self-write');
    const out = path.join(root, 'bundle');
    writeSkill(path.join(out, 'skills'), 'alpha');
    const skill = path.join(out, 'skills', 'alpha', 'SKILL.md');
    const manifest = path.join(out, 'plugin.json');
    fs.writeFileSync(skill, '---\nname: alpha\nnotes: personal annotation\n---\nBody.\n');
    fs.writeFileSync(manifest, '{"notes":"preserve"}');
    const before = [fs.readFileSync(skill), fs.readFileSync(manifest)];

    const result = run('export', '--path', root, '--target=antigravity', '--out', out);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('skills/alpha/SKILL.md');
    expect([fs.readFileSync(skill), fs.readFileSync(manifest)]).toEqual(before);
  });

  it.each(['junction', 'hardlink'])('also recognizes an input through a %s', (kind) => {
    const source = path.join(cwd, 'source-' + kind);
    const out = path.join(cwd, 'out-' + kind);
    writeSkill(path.join(source, 'skills'), 'alpha');
    const relative = 'skills/alpha/SKILL.md';
    const before = fs.readFileSync(path.join(source, relative));
    if (kind === 'junction') {
      fs.symlinkSync(source, out, 'junction');
    } else {
      fs.mkdirSync(path.dirname(path.join(out, relative)), { recursive: true });
      fs.linkSync(path.join(source, relative), path.join(out, relative));
    }
    const result = run('export', '--path', source, '--target=antigravity', '--out', out);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('scanned input');
    expect(fs.existsSync(path.join(out, 'plugin.json'))).toBe(false);
    expect(fs.readFileSync(path.join(source, relative))).toEqual(before);
  });

  it.each(['hardlink', 'replacement', 'new-selection', 'late-link'])('retains the actual input when paths change: %s', (kind) => {
    const dir = path.join(cwd, 'changed-' + kind);
    const dest = path.join(dir, 'out', '.claude', 'skills', 'alpha', 'SKILL.md');
    const source = kind === 'replacement' ? path.dirname(path.dirname(dest)) : path.join(dir, 'source');
    const original = path.join(source, 'alpha', 'SKILL.md');
    writeSkill(source, 'alpha');
    fs.appendFileSync(original, 'Keep this annotation.\n');
    fs.symlinkSync(source, path.join(dir, 'selected'), 'junction');
    writeSkill(path.join(dir, 'other'), 'alpha');
    if (kind === 'hardlink') {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.linkSync(original, dest);
    }
    const before = fs.readFileSync(original);
    const edit = Buffer.from('New edit at the original path.\n');
    if (kind === 'new-selection') {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, edit);
    }
    fs.writeFileSync(path.join(dir, 'edited'), edit);

    // Only in this child: retarget the selected alias during a read, or add
    // a hard link between preflight and the actual write. No timing sleeps.
    const change = path.join(dir, 'change.mjs');
    fs.writeFileSync(change, `
      import fs from 'node:fs';
      import path from 'node:path';
      const dest = path.resolve('out/.claude/skills/alpha/SKILL.md');
      const read = fs.readFileSync;
      const mkdir = fs.mkdirSync;
      if (process.env.CHANGE === 'late-link') {
        fs.mkdirSync = (dir, ...args) => {
          const result = mkdir(dir, ...args);
          if (dir === path.dirname(dest)) fs.linkSync('source/alpha/SKILL.md', dest);
          return result;
        };
      } else {
        fs.readFileSync = (...args) => {
          const text = read(...args);
          if (typeof text === 'string' && text.includes('Keep this annotation.')) {
            fs.readFileSync = read;
            fs.renameSync('selected', 'old-selection');
            const next = process.env.CHANGE === 'new-selection' ? 'out/.claude/skills' : 'other';
            fs.symlinkSync(path.resolve(next), 'selected', 'junction');
            if (process.env.CHANGE === 'replacement') {
              fs.renameSync(dest, 'retained');
              fs.renameSync('edited', dest);
            }
          }
          return text;
        };
      }
    `);
    const result = spawnSync(process.execPath, [
      '--import', pathToFileURL(change).href, cli, 'export', '--path', 'selected', '--out', 'out', '--json',
    ], { cwd: dir, env: { HOME: home, USERPROFILE: home, NO_COLOR: '1', CHANGE: kind }, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('scanned input');
    expect(fs.readFileSync(kind === 'replacement' ? path.join(dir, 'retained') : original)).toEqual(before);
    expect(fs.readFileSync(dest)).toEqual(kind === 'replacement' || kind === 'new-selection' ? edit : before);
  });

  it('keeps legitimate skills below --out when their files are not overwritten', () => {
    const root = path.join(cwd, 'manual');
    const out = path.join(root, 'bundle');
    writeSkill(path.join(out, 'handwritten', 'skills'), 'alpha');
    const result = run('export', '--path', root, '--target=antigravity', '--out', out, '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).skillCount).toBe(1);
    expect(fs.existsSync(path.join(out, 'skills', 'alpha', 'SKILL.md'))).toBe(true);
  });
});

describe('CLI MCP files with a UTF-8 BOM', () => {
  const server = { command: 'fixture-planner', args: ['周报', 'a\uFEFFb'], disabled: true };
  const config = { mcpServers: { planner: server } };

  beforeAll(() => {
    const dir = path.join(cwd, 'bom config');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'mcp.json'), '\uFEFF' + JSON.stringify(config, null, 2).replace(/\n/g, '\r\n'));
  });

  it.each(['bom config', 'bom config/mcp.json'])('scans a saved configuration via %s', (input) => {
    const result = run('scan', '--path', input, '--json');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      summary: { mcpServerCount: 1, activeMcpCount: 0 },
      mcpServers: [{ name: 'planner', ...server }],
    });
  });

  it('keeps disabled state and literal text in both the preview and the written bundle', () => {
    const args = ['export', '--path=bom config', '--target=portable-json', '--json'];
    const preview = run(...args);
    const written = run(...args, '--out=bom archive');
    const archive = path.join(cwd, 'bom archive', 'skilldeck-bundle.json');
    for (const result of [preview, written]) {
      expect(result.status).toBe(0);
      const bundle = JSON.parse(result.stdout);
      expect(bundle.mcpCount).toBe(1);
      expect(JSON.parse(bundle.files[0].content).mcpServers).toEqual(config.mcpServers);
    }
    expect(JSON.parse(fs.readFileSync(archive, 'utf8')).mcpServers).toEqual(config.mcpServers);
  });

  it.each(['', '\uFEFF'])('does not replace a scanned config or the preceding manifest (prefix %j)', (prefix) => {
    const dir = path.join(cwd, prefix ? 'original bom' : 'original plain');
    const file = path.join(dir, 'mcp.json');
    const manifest = path.join(dir, 'plugin.json');
    fs.mkdirSync(dir, { recursive: true });
    const original = prefix + JSON.stringify({ theme: 'night', ...config });
    fs.writeFileSync(file, original);
    fs.writeFileSync(manifest, '{"notes":"preserve"}');
    const result = run('export', '--path', dir, '--target=antigravity', '--out', dir, '--json');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('mcp.json is also a scanned input');
    expect(result.stdout).toBe('');
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(fs.readFileSync(manifest, 'utf8')).toBe('{"notes":"preserve"}');
  });

  it('also protects a settings file discovered without an explicit --path', () => {
    const selected = path.join(root, 'isolated home');
    const file = path.join(selected, '.gemini', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const original = '\uFEFF' + JSON.stringify({ theme: 'night', ...config });
    fs.writeFileSync(file, original);
    const result = spawnSync(process.execPath, [cli, 'export', '--target=gemini-cli', '--out', selected], {
      cwd,
      env: { HOME: selected, USERPROFILE: selected, NO_COLOR: '1' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('settings.json is also a scanned input');
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
  });
});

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
