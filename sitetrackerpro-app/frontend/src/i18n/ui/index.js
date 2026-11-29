// Interface phrases that are not part of a screen's main vocabulary.
//
// The screens are written in English, and translating them one `t('key')` at a time leaves
// a long tail of buttons, panel headings, empty states and guidance sentences in English.
// These phrases are kept keyed by the English text itself, so a component can ask for a
// translation of the words it already renders and fall back to English when no translation
// exists. Nothing keyed here is project data: names, amounts and codes never enter the table,
// so a project called "Bole Tower" stays "Bole Tower" in every language.

import i18n, { currentLanguage } from '../index';

const parts = require.context('.', false, /^\.\/part\d+\.js$/);

const rows = parts
  .keys()
  .sort()
  .flatMap(key => parts(key).default);

const byLanguage = { en: new Map(), am: new Map(), om: new Map() };

rows.forEach(([english, amharic, oromo]) => {
  if (!english) return;
  byLanguage.en.set(english, english);
  if (amharic) byLanguage.am.set(english, amharic);
  if (oromo) byLanguage.om.set(english, oromo);
});

export const UI_PHRASE_COUNT = rows.length;

// Language changes re-render the shell (it subscribes through useTranslation), and every
// screen below it re-renders with it, so this reads the live language rather than caching.
export function tr(text) {
  if (typeof text !== 'string' || text === '') return text;
  const table = byLanguage[currentLanguage()] || byLanguage.en;
  return table.get(text) || text;
}

export function hasTranslation(text) {
  return byLanguage[currentLanguage()].has(text);
}

export { i18n };
