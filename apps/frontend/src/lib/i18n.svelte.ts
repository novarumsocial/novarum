import {
  catalogsByLanguage,
  languageOptions as optionsFor,
  translate,
  type Catalog,
  type Vars,
} from '@novarum/i18n';
import { settings } from './settings.svelte';

const catalogs = catalogsByLanguage(
  import.meta.glob<Catalog>('../../../i18n/locales/*.json', { eager: true, import: 'default' })
);

export const languageOptions = optionsFor(catalogs);

/** Reads the language from settings, so text using it updates when the language changes. */
export const t = (key: string, vars?: Vars) =>
  translate(catalogs, settings.value.language, key, vars);
