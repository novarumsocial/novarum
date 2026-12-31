import { describe, expect, test } from 'bun:test';
import {
  applySearchSuggestion,
  foldAccents,
  highlightMatches,
  historyPageSize,
  matchesSearch,
  parseSearchQuery,
  searchHistory,
  searchSuggestions,
  searchWords,
} from '../../utils/messageSearch';

describe('parseSearchQuery', () => {
  test('splits filters from the text', () => {
    const parsed = parseSearchQuery(
      'deploy  from:Alice from:@bob:Example.com has:LINK after:2026-01-01 before:2026-02-01 notes'
    );
    expect(parsed).toEqual({
      ok: true,
      query: {
        text: 'deploy notes',
        from: [
          { username: 'alice', homeserver: null },
          { username: 'bob', homeserver: 'example.com' },
        ],
        has: ['link'],
        after: new Date('2026-01-02T00:00:00.000Z'),
        before: new Date('2026-02-01T00:00:00.000Z'),
      },
    });
  });

  test('unknown has: values and bad dates are errors', () => {
    expect(parseSearchQuery('has:pony').ok).toBe(false);
    expect(parseSearchQuery('before:soon').ok).toBe(false);
    expect(parseSearchQuery('after:2026-13-01').ok).toBe(false);
  });

  test('a filter word without a value, or an unknown key, is plain text', () => {
    expect(parseSearchQuery('from: http://x.org').ok && parseSearchQuery('from:').ok).toBe(true);
    const parsed = parseSearchQuery('to:bob from:');
    expect(parsed.ok && parsed.query.text).toBe('to:bob from:');
  });

  test('NUL bytes separate words', () => {
    const parsed = parseSearchQuery('a\u0000b');
    expect(parsed.ok && parsed.query.text).toBe('a b');
  });
});

test('searchWords keeps the words to highlight, without filters', () => {
  expect(searchWords("Hello, O'Reilly from:bob has:link café")).toEqual([
    'hello',
    'o',
    'reilly',
    'café',
  ]);
});

test('highlightMatches marks word starts only, case-insensitively, and treats words as plain text', () => {
  expect(highlightMatches('Hello shell, HELp', ['hel'])).toEqual([
    { text: 'Hel', match: true },
    { text: 'lo shell, ', match: false },
    { text: 'HEL', match: true },
    { text: 'p', match: false },
  ]);
  expect(highlightMatches('a.b (c)', ['.', '('])).toEqual([
    { text: 'a.b ', match: false },
    { text: '(', match: true },
    { text: 'c)', match: false },
  ]);
  expect(highlightMatches('plain', [])).toEqual([{ text: 'plain', match: false }]);
});

test('accents are ignored when highlighting, but kept in the text', () => {
  for (const text of ['un Café', 'un Café'.normalize('NFD')])
    for (const word of ['cafe', 'café'])
      expect(highlightMatches(text, [word])).toEqual([
        { text: 'un ', match: false },
        { text: 'Café', match: true },
      ]);
  expect(highlightMatches('Łódź', ['lodz'])).toEqual([{ text: 'Łódź', match: true }]);
  // the same letters in every script that isn't accented Latin
  expect(foldAccents('が 한국어 👍🏽 niño')).toBe('が 한국어 👍🏽 nino');
  // a letter that normalising would split in two must not shift what follows
  expect(highlightMatches('\u0958 cafe', ['cafe']).at(-1)).toEqual({ text: 'cafe', match: true });
});

test('scripts without spaces are kept whole and highlighted anywhere', () => {
  expect(searchWords('天気 วันนี้ hello-you')).toEqual(['天気', 'วันนี้', 'hello', 'you']);
  expect(highlightMatches('いい天気 shell', ['天気', 'hel'])).toEqual([
    { text: 'いい', match: false },
    { text: '天気', match: true },
    { text: ' shell', match: false },
  ]);
});

describe('searchSuggestions', () => {
  const members = [
    { username: 'alice', server: 'a.test', displayName: 'Alice' },
    { username: 'bob', server: 'a.test', displayName: 'Robert' },
    { username: 'bob', server: 'b.test', displayName: null },
  ];
  const values = (raw: string) =>
    searchSuggestions(raw, members, new Date('2026-03-10T12:00:00Z')).map((s) => s.value);

  test('offers the filters for an empty or partial last word, and nothing for plain text', () => {
    expect(values('')).toEqual(['from:', 'has:', 'before:', 'after:']);
    expect(values('deploy ')).toEqual(['from:', 'has:', 'before:', 'after:']);
    expect(values('deploy B')).toEqual(['before:']);
    expect(values('deploy')).toEqual([]);
  });

  test('from: matches usernames and display names, with the full handle when a username repeats', () => {
    expect(values('from:')).toEqual(['from:alice ', 'from:@bob:a.test ', 'from:@bob:b.test ']);
    expect(values('x from:rob')).toEqual(['from:@bob:a.test ']);
    expect(values('from:@AL')).toEqual(['from:alice ']);
  });

  test('has: values and dates', () => {
    expect(values('has:i')).toEqual(['has:image ']);
    expect(values('before:')).toEqual(['before:2026-03-10 ', 'before:2026-03-03 ']);
    expect(values('after:2026-03-0')).toEqual(['after:2026-03-03 ']);
    expect(values('after:2026-03-03')).toEqual([]);
  });

  test('applying a suggestion swaps only the last word', () => {
    expect(applySearchSuggestion('deploy fr', { label: '', value: 'from:' })).toBe('deploy from:');
    expect(applySearchSuggestion('a ', { label: '', value: 'has:' })).toBe('a has:');
  });
});

describe('searching an encrypted chat on the device', () => {
  const message = {
    content: 'Meet me at the Café, see https://example.com' as string | null,
    author: { username: 'Alice', homeserver: 'Example.com' },
    attachments: [{ contentType: 'text/plain' }],
    createdAt: '2026-01-15T12:00:00.000Z',
  };
  const matches = (raw: string, input: object = message) => {
    const parsed = parseSearchQuery(raw);
    if (!parsed.ok) throw new Error(parsed.error);
    return matchesSearch(input as typeof message, parsed.query);
  };

  test('finds what the server would', () => {
    for (const found of [
      'cafe',
      'caf meet',
      'from:alice',
      'from:bob from:@ALICE:example.com café',
      'has:link has:attachment',
      'after:2026-01-14 before:2026-01-16',
    ]) {
      expect(matches(found), found).toBe(true);
    }
    for (const missed of [
      'afe', // only the start of a word counts
      'cafe tea', // every word has to be there
      'from:bob cafe',
      'from:alice:other.test',
      'has:image',
      'before:2026-01-15',
      'after:2026-01-15',
      '---',
    ]) {
      expect(matches(missed), missed).toBe(false);
    }
    expect(matches('from:alice', { ...message, system: { type: 'call' } })).toBe(false);
    expect(matches('cafe', { ...message, content: null })).toBe(false);
  });

  // message 1 is the oldest, and every 40th one matches
  const history = Array.from({ length: 250 }, (_, i) => ({
    ...message,
    content: (i + 1) % 40 ? 'nothing' : `needle ${i + 1}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, i + 1)),
  }));
  const loadPage = async (offset: number) =>
    history.slice(Math.max(0, history.length - offset - historyPageSize), history.length - offset);
  const search = async (cursor: string | null, options: object = {}, raw = 'needle') => {
    const { data } = await searchHistory(
      raw,
      cursor,
      { wanted: 25, maxPages: 1, ...options },
      loadPage
    );
    return { ...data!, messages: data!.messages.map(({ content }) => content) };
  };

  test('goes back page by page, newest first, until the first message', async () => {
    const first = await search(null);
    expect(first.messages).toEqual(['needle 240', 'needle 200', 'needle 160']);
    expect(first.searchedTo).toEqual(history[150]!.createdAt);
    const second = await search(first.nextCursor);
    expect(second.messages).toEqual(['needle 120', 'needle 80']);
    expect(second.searchedTo).toEqual(history[50]!.createdAt);
    const last = await search(second.nextCursor);
    expect(last).toEqual({ messages: ['needle 40'], nextCursor: null, searchedTo: null });
  });

  test('stops once it has enough, or got to the day the search starts', async () => {
    expect((await search(null, { maxPages: 5 })).messages).toHaveLength(6);
    expect((await search(null, { maxPages: 5, wanted: 2 })).messages).toHaveLength(3);
    const none = await search(null, {}, 'needle after:2026-01-01');
    expect(none).toEqual({ messages: [], nextCursor: null, searchedTo: null });
  });

  test('says what is wrong with the query, or that a page could not be loaded', async () => {
    const limits = { wanted: 25, maxPages: 1 };
    const bad = await searchHistory('has:music', null, limits, loadPage);
    expect(bad.error?.value.error).toBe('Unknown filter has:music');
    expect((await searchHistory('x', null, limits, async () => null)).data).toBeNull();
  });
});
