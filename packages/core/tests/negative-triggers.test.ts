import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectTriggerConflicts, extractNegativeTriggers, scanRoots, simulatePromptRouting } from '../src/index.js';

function rules(...descriptions: string[]) {
  const rootPath = mkdtempSync(join(tmpdir(), 'skilldeck-clauses-'));
  try {
    descriptions.forEach((description, i) => {
      writeFileSync(join(rootPath, `rule${i}.mdc`), `---\ndescription: ${JSON.stringify(description)}\n---\nBody.\n`);
    });
    return scanRoots([{ rootPath, platform: 'custom' }]).skills;
  } finally {
    rmSync(rootPath, { recursive: true, force: true });
  }
}

describe('short negative trigger clauses', () => {
  it.each([
    ['校对文稿。不负责翻译。', '翻译', '校对'],
    ['编辑图片。不要用于排版。', '排版', '图片'],
    ['Check BUILD guides. Not for UI.', 'UI', 'BUILD'],
    ['Inspect RAIL layouts. Do not use for AI.', 'AI', 'RAIL'],
  ])('does not activate from the exclusion in %s', (description, excluded, positive) => {
    const skills = rules(description);
    expect(skills[0]?.negativeTriggers).toEqual([excluded]);
    expect(simulatePromptRouting(excluded, skills)).toMatchObject({ matches: [], projectedActivatedTokens: 0 });
    expect(simulatePromptRouting(positive, skills).matches[0]?.confidence).toBe('high');
  });

  it('keeps a shared exclusion out of the conflict radar', () => {
    expect(detectTriggerConflicts(rules('Not for UI.', 'UI.'))).toEqual([]);
    expect(detectTriggerConflicts(rules('UI.', 'UI.'))).toHaveLength(1);
  });

  it('keeps separate clauses, including repeated terms, without changing positive text', () => {
    const skills = rules('Check BUILD. Not for UI. Not for UI. Never trigger on CI.');
    expect(skills[0]?.negativeTriggers.slice().sort()).toEqual(['CI', 'UI', 'UI']);
    expect(simulatePromptRouting('UI CI', skills).matches).toEqual([]);
    expect(simulatePromptRouting('BUILD', skills).matches).toHaveLength(1);
  });

  it('does not promote an individual character into a boundary', () => {
    expect(extractNegativeTriggers('Not for X. 勿用于图。')).toEqual([]);
  });
});
