// Hermes lacks some web APIs that Eden and Zod rely on. Import this first, before anything else.
import 'react-native-url-polyfill/auto';
// Hermes has no Intl.PluralRules, which `translate` in @novarum/i18n needs for any string with a `count`.
// Order matters: PluralRules needs Intl.Locale. `polyfill-force` skips a check that is slow on Android.
import '@formatjs/intl-locale/polyfill-force.js';
import '@formatjs/intl-pluralrules/polyfill-force.js';
// add one of these for every language in apps/i18n/locales
import '@formatjs/intl-pluralrules/locale-data/en.js';
