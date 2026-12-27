import { describe, expect, test } from 'bun:test';
import { maxPreviewsPerMessage, previewableLinks } from '../../utils/linkPreviews';

describe('previewableLinks', () => {
  test.each<[string, string | null, string[]]>([
    ['nothing', null, []],
    ['no links', 'just text, ftp://a.test and javascript:alert(1)', []],
    ['a bare link', 'https://a.test', ['https://a.test/']],
    [
      'trailing punctuation',
      'see https://a.test/x, or https://b.test/y!',
      ['https://a.test/x', 'https://b.test/y'],
    ],
    ['parentheses around it', '(https://a.test/x).', ['https://a.test/x']],
    ['parentheses inside it', 'https://a.test/x_(y)', ['https://a.test/x_(y)']],
    ['a markdown link', '[hi](https://a.test/x)', ['https://a.test/x']],
    [
      'bold and spoilers',
      '**https://a.test/x** ||https://b.test/y||',
      ['https://a.test/x', 'https://b.test/y'],
    ],
    ['the same link twice', 'https://a.test https://a.test/', ['https://a.test/']],
    ['opted out', '<https://a.test/x>', []],
    ['inline code', '`https://a.test/x`', []],
    ['a code block', '```\nhttps://a.test/x\n```', []],
    ['not a valid url', 'https://', []],
    ['too long', `https://a.test/${'x'.repeat(2048)}`, []],
  ])('%s', (_, content, links) => {
    expect(previewableLinks(content)).toEqual(links);
  });

  test('a message full of links only gets the first few', () => {
    const content = Array.from({ length: 50 }, (_, i) => `https://a.test/${i}`).join(' ');
    expect(previewableLinks(content)).toHaveLength(maxPreviewsPerMessage);
  });
});
