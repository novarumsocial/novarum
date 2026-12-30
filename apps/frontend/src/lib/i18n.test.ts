import { expect, test } from 'bun:test';
import { catalogsByLanguage, translate } from '@novarum/i18n';

test('locale files named with an underscore work with plurals', () => {
  const catalogs = catalogsByLanguage({
    '../locales/en.json': { files_one: '{{count}} file', files_other: '{{count}} files' },
    '../locales/pt_BR.json': { files_one: '{{count}} arquivo', files_other: '{{count}} arquivos' },
  });
  expect(Object.keys(catalogs)).toEqual(['en', 'pt-BR']);
  expect(translate(catalogs, 'pt-BR', 'files', { count: 2 })).toBe('2 arquivos');
});
