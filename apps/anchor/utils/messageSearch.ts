import { z } from 'zod';

// The search box syntax, shared with the clients so they highlight the same words the server matched:
// free text plus `from:alice` / `from:@alice:example.com`, `has:attachment|image|link`,
// `before:2026-01-31` and `after:2026-01-01` (whole UTC days, both exclusive).

export const maxSearchQueryLength = 200;
const hasValues = ['attachment', 'image', 'link'] as const;
const filterPattern = /^(from|has|before|after):(.+)$/i;
const dateSchema = z.iso.date();

// scripts written without spaces: Postgres sees a whole sentence as one word, so these match anywhere
const spacelessPattern =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
export const isSpaceless = (word: string) => spacelessPattern.test(word);

const plainLetters: Record<string, string> = { ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D' };
/** "Café" as "Cafe", like searchableText in the database. Never changes the length of NFC text. */
export const foldAccents = (text: string) =>
  text.replace(/[^\0-\x7f]/gu, (letter) => {
    const base = letter
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .normalize('NFC');
    return plainLetters[base] ?? (base.length === letter.length ? base : letter);
  });

export type SearchQuery = {
  text: string;
  from: { username: string; homeserver: string | null }[];
  has: (typeof hasValues)[number][];
  before: Date | null;
  after: Date | null;
};

export function parseSearchQuery(raw: string) {
  const query: SearchQuery = { text: '', from: [], has: [], before: null, after: null };
  const words: string[] = [];
  // Postgres can't hold a NUL in text, so it separates words like a space
  for (const token of raw.split(/[\s\0]+/).filter(Boolean)) {
    const [, key, value = ''] = filterPattern.exec(token) ?? [];
    switch (key?.toLowerCase()) {
      case 'from': {
        const [username = '', homeserver] = value.replace(/^@/, '').toLowerCase().split(/:(.*)/);
        if (username) query.from.push({ username, homeserver: homeserver || null });
        break;
      }
      case 'has': {
        const has = z.enum(hasValues).safeParse(value.toLowerCase());
        if (!has.success) return { ok: false as const, error: `Unknown filter has:${value}` };
        query.has.push(has.data);
        break;
      }
      case 'before':
      case 'after': {
        if (!dateSchema.safeParse(value).success) {
          return { ok: false as const, error: `${key}: needs a date like 2026-01-31` };
        }
        const day = new Date(`${value}T00:00:00.000Z`);
        if (key.toLowerCase() === 'before') query.before = day;
        else query.after = new Date(day.getTime() + 24 * 60 * 60 * 1000);
        break;
      }
      default:
        words.push(token);
    }
  }
  query.text = words.join(' ');
  return { ok: true as const, query };
}

// `hint` is a `chat.search.hint` string in apps/i18n; `detail` is shown as it is
export type SearchSuggestion = {
  label: string;
  value: string;
  detail?: string;
  hint?: 'user' | 'has' | 'date' | 'today' | 'weekAgo';
};

const filterHints: SearchSuggestion[] = [
  { label: 'from:', hint: 'user', value: 'from:' },
  { label: 'has:', hint: 'has', value: 'has:' },
  { label: 'before:', hint: 'date', value: 'before:' },
  { label: 'after:', hint: 'date', value: 'after:' },
];
const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/**
 * What the search box offers for the word being typed (the last one): the filters, then once one is
 * picked, matching members, `has:` values or dates. `value` replaces that word; values ending in a
 * space are complete, the bare filters keep suggesting.
 */
export function searchSuggestions(
  raw: string,
  members: { username: string; server: string; displayName?: string | null }[],
  today = new Date()
): SearchSuggestion[] {
  const word = raw.split(/\s/).at(-1)!.toLowerCase();
  const [, key, value = ''] = /^(from|has|before|after):(.*)$/.exec(word) ?? [];
  if (key === 'from') {
    const typed = value.replace(/^@/, '');
    return members
      .filter((member) =>
        [member.username, member.displayName ?? ''].some((name) =>
          name.toLowerCase().startsWith(typed)
        )
      )
      .slice(0, 8)
      .map((member) => {
        // a username that is on more than one homeserver needs the full handle to pick one
        const shared = members.some(
          (other) => other.username === member.username && other.server !== member.server
        );
        const handle = shared ? `@${member.username}:${member.server}` : member.username;
        return {
          label: member.displayName || member.username,
          detail: handle,
          value: `from:${handle} `,
        };
      });
  }
  if (key === 'has') {
    return hasValues
      .filter((has) => has.startsWith(value))
      .map((has) => ({ label: has, value: `has:${has} ` }));
  }
  if (key === 'before' || key === 'after') {
    const days = [
      { hint: 'today' as const, date: today },
      { hint: 'weekAgo' as const, date: new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000) },
    ];
    return days
      .map(({ hint, date }) => ({
        label: isoDay(date),
        hint,
        value: `${key}:${isoDay(date)} `,
      }))
      .filter((day) => day.label.startsWith(value) && day.label !== value);
  }
  return filterHints.filter((hint) => hint.value.startsWith(word) && hint.value !== word);
}

/** `raw` with its last word swapped for a picked suggestion. */
export const applySearchSuggestion = (raw: string, suggestion: SearchSuggestion) =>
  raw.replace(/\S*$/, suggestion.value);

export const exampleSearchFilters = [
  'from:alice',
  'has:link',
  'has:attachment',
  'before:2026-01-31',
  'after:2026-01-01',
];

/** The words a result is highlighted with: what's left of the query after its filters. */
export const searchWords = (raw: string) =>
  raw
    .split(/\s+/)
    .filter((token) => token && !filterPattern.test(token))
    .flatMap((token) =>
      isSpaceless(token) ? token.toLowerCase() : token.toLowerCase().split(/[^\p{L}\p{N}]+/u)
    )
    .filter(Boolean);

/** `text` cut into pieces, with `match` set on the starts of words that one of `words` begins (anywhere for spaceless scripts). */
export function highlightMatches(raw: string, words: string[]) {
  const text = raw.normalize('NFC');
  const pieces: { text: string; match: boolean }[] = [];
  const escaped = words.map((word) => {
    const literal = foldAccents(word.normalize('NFC')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return isSpaceless(word) ? literal : `(?<![\\p{L}\\p{N}])${literal}`;
  });
  if (!escaped.length) return [{ text, match: false }];
  const pattern = new RegExp(escaped.join('|'), 'giu');
  let last = 0;
  for (const found of foldAccents(text).matchAll(pattern)) {
    if (found.index > last) pieces.push({ text: text.slice(last, found.index), match: false });
    last = found.index + found[0].length;
    pieces.push({ text: text.slice(found.index, last), match: true });
  }
  if (last < text.length) pieces.push({ text: text.slice(last), match: false });
  return pieces;
}

type SearchedMessage = {
  content: string | null;
  author: { username: string; homeserver: string };
  attachments: { contentType: string }[];
  createdAt: string | Date;
  system?: unknown;
};

/** What the server's search does in SQL, for the messages only the clients can read. */
export function matchesSearch(message: SearchedMessage, query: SearchQuery) {
  const content = message.content ?? '';
  const createdAt = new Date(message.createdAt);
  const has = {
    link: /https?:\/\//i.test(content),
    attachment: message.attachments.length > 0,
    image: message.attachments.some(({ contentType }) => contentType.startsWith('image/')),
  };
  const isFrom = ({ username, homeserver }: SearchQuery['from'][number]) =>
    username === message.author.username.toLowerCase() &&
    (!homeserver || homeserver === message.author.homeserver.toLowerCase());
  const words = searchWords(query.text);
  return (
    !message.system &&
    (!query.from.length || query.from.some(isFrom)) &&
    query.has.every((kind) => has[kind]) &&
    (!query.before || createdAt < query.before) &&
    (!query.after || createdAt >= query.after) &&
    (!query.text || words.length > 0) &&
    words.every((word) => highlightMatches(content, [word]).some((piece) => piece.match))
  );
}

export const historyPageSize = 100;

/**
 * Searches an encrypted chat on this device, from the newest message back. Reading them takes a while,
 * so it stops after `maxPages`, or once it has enough; `nextCursor` goes on from there.
 */
export async function searchHistory<T extends SearchedMessage>(
  raw: string,
  cursor: string | null,
  { wanted, maxPages }: { wanted: number; maxPages: number },
  loadPage: (offset: number) => Promise<T[] | null>
) {
  const failed = (error?: string) => ({ data: null, error: { value: { error } } });
  const parsed = parseSearchQuery(raw);
  if (!parsed.ok) return failed(parsed.error);
  const { query } = parsed;

  let offset = Number(cursor ?? 0);
  let searchedTo: Date | null = null;
  const messages: T[] = [];
  for (let page = 0; page < maxPages && messages.length < wanted; page++) {
    const loaded = await loadPage(offset);
    if (!loaded) return failed();
    offset += loaded.length;
    messages.push(...loaded.filter((message) => matchesSearch(message, query)).reverse());
    searchedTo = loaded[0] ? new Date(loaded[0].createdAt) : null;
    const isLast =
      loaded.length < historyPageSize || (query.after && searchedTo && searchedTo < query.after);
    if (isLast) return { data: { messages, nextCursor: null, searchedTo: null }, error: null };
  }
  return { data: { messages, nextCursor: String(offset), searchedTo }, error: null };
}
