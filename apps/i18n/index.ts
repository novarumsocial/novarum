// Shared by apps/frontend and apps/native. The strings live in ./locales as i18next v4 JSON, translated on
// Weblate: `{{name}}` placeholders, plurals as `key_one` / `key_other` (picked with Intl.PluralRules).
import { z } from 'zod';

export type Catalog = { [key: string]: string | Catalog };
export type Vars = Record<string, string | number>;

export const fallbackLanguage = 'en';

function lookup(catalog: Catalog | undefined, key: string) {
  const value = key.split('.').reduce<unknown>((node, part) => (node as Catalog)?.[part], catalog);
  return z.string().min(1).safeParse(value).data;
}

export function translate(
  catalogs: Record<string, Catalog>,
  language: string,
  key: string,
  vars?: Vars
) {
  const count = z.number().safeParse(vars?.count).data;
  const keys =
    count === undefined
      ? [key]
      : [`${key}_${new Intl.PluralRules(language).select(count)}`, `${key}_other`, key];
  const text =
    [language, fallbackLanguage]
      .flatMap((lang) => keys.map((k) => lookup(catalogs[lang], k)))
      .find(Boolean) ?? key;
  return text.replace(/{{\s*(\w+)\s*}}/g, (match, name) => String(vars?.[name] ?? match));
}

/**
 * Turns `{ '…/locales/en.json': catalog }` (from import.meta.glob or require.context) into `{ en: catalog }`.
 * Weblate may name files `pt_BR.json`, but Intl only takes `pt-BR`.
 */
export function catalogsByLanguage(files: Record<string, Catalog>) {
  return Object.fromEntries(
    Object.entries(files).map(([path, catalog]) => [
      path.replace(/^.*\/|\.json$/g, '').replaceAll('_', '-'),
      catalog,
    ])
  );
}

/** Every language with a locale file, named in its own language (its `language` string). */
export function languageOptions(catalogs: Record<string, Catalog>) {
  return Object.keys(catalogs)
    .sort()
    .map((value) => ({ value, label: lookup(catalogs[value], 'language') ?? value }));
}
