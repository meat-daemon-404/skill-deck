import { describe, expect, it } from 'vitest';
import { extractLocalLinks } from '../src/frontmatter.js';

describe('angle-wrapped relative Markdown links', () => {
  it('keeps spaces, Unicode, punctuation and order with bare-path links', () => {
    const markdown = [
      '[start](./refs/start.md)',
      '[guide](<./资料/季度 笔记.md#results> "Quarterly notes")',
      String.raw`![figure]( <./refs/chart \(2026\).png> 'Chart' )`,
      '[plan](<./refs/Meeting notes.md?view=short> (Meeting))',
      '[duplicate](<./refs/start.md>)',
    ].join('\r\n');
    expect(extractLocalLinks(markdown)).toEqual([
      './refs/start.md', './资料/季度 笔记.md', './refs/chart (2026).png',
      './refs/Meeting notes.md',
    ]);
  });

  it('retains ordinary links and ignores nonlocal or malformed destinations and fenced examples', () => {
    const markdown = [
      '[external](<https://example.invalid/a>)',
      '[fragment](<#start>)',
      '[empty](<>)',
      '[template](<{{guide}}>)',
      '[absolute](</absolute/figure.png>)',
      '[missing closer](<./refs/notes.md)',
      '[line break](<./refs/first\nsecond.md>)',
      '```markdown',
      '[example](<./refs/example only.md>)',
      '```',
      '[broken](./refs/ordinary-missing.md)',
    ].join('\n');
    expect(extractLocalLinks(markdown)).toEqual(['./refs/ordinary-missing.md']);
  });
});
