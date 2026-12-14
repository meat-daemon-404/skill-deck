import { describe, expect, it } from 'vitest';
import { extractLocalLinks } from '../src/frontmatter.js';

describe('Markdown links outside fenced examples', () => {
  const sample = '[example](./example.md)';
  const guide = '[guide](./guide.md#intro)';

  it.each([
    ['~~~md', '~~~'],
    ['   ~~~~ md', '  ~~~~~\t'],
    ['````markdown', '````'],
  ])('keeps links after %s but ignores shorter and mixed markers inside', (open, close) => {
    const text = [open, '```', sample, '```', close, guide].join('\r\n');
    expect(extractLocalLinks(text)).toEqual(['./guide.md']);
  });

  it.each(['- ', '1. ', '> '])('preserves prose after a %s fenced example', (prefix) => {
    const pad = prefix === '> ' ? prefix : ' '.repeat(prefix.length);
    const text = [prefix + '```md', pad + sample, pad + '```', guide].join('\n');
    expect(extractLocalLinks(text)).toEqual(['./guide.md']);
  });

  it('does not let a quoted list or unclosed list example hide following prose', () => {
    const quoted = ['> - ```md', '>   ' + sample, '>   ```', guide];
    const unclosed = ['- Usage:', '  ~~~md', '  ' + sample, guide];
    expect(extractLocalLinks(quoted.join('\n'))).toEqual(['./guide.md']);
    expect(extractLocalLinks(unclosed.join('\n'))).toEqual(['./guide.md']);
  });

  it('skips standalone tilde-fenced samples', () => {
    expect(extractLocalLinks(['~~~markdown', sample, '~~~'].join('\n'))).toEqual([]);
  });

  it('does not pair markers across separate blocks and hide a real link', () => {
    const text = ['~~~md', '```', '~~~', guide, '```text', sample, '```'].join('\n');
    expect(extractLocalLinks(text)).toEqual(['./guide.md']);
  });

  it('requires a matching closing fence on its own line', () => {
    const text = ['```text', 'literal ```', '``` not a closer', sample, '````', guide].join('\n');
    expect(extractLocalLinks(text)).toEqual(['./guide.md']);
  });

  it('skips an unclosed example until the end of the document', () => {
    expect(extractLocalLinks([guide, '~~~', sample].join('\n'))).toEqual(['./guide.md']);
  });

  it('keeps inline triple-backtick examples separate from following prose', () => {
    expect(extractLocalLinks('```' + sample + '``` ' + guide)).toEqual(['./guide.md']);
  });
});
