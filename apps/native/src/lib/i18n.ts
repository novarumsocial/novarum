// Port of apps/frontend/src/lib/i18n.svelte.ts
import { useCallback } from 'react';
import {
  catalogsByLanguage,
  languageOptions as optionsFor,
  translate,
  type Catalog,
  type Vars,
} from '@novarum/i18n';
import { settings, useSettings } from './settings';

const files = require.context('../../../i18n/locales', false, /\.json$/);
const catalogs = catalogsByLanguage(
  Object.fromEntries(files.keys().map((path) => [path, files(path) as Catalog]))
);

export const languageOptions = optionsFor(catalogs);

/** For code outside React; components use `useT` so they re-render when the language changes. */
export const t = (key: string, vars?: Vars) => translate(catalogs, settings().language, key, vars);

export function useT() {
  const language = useSettings((s) => s.language);
  return useCallback(
    (key: string, vars?: Vars) => translate(catalogs, language, key, vars),
    [language]
  );
}
