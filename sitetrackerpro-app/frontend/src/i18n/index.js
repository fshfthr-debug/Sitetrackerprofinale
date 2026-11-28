// i18next bootstrap for SiteTrackerPro.
//
// The chosen language lives in localStorage under `stp_lang` so a field engineer who switches
// to Amharic on a shared tablet finds it still in Amharic after a reload. The document's `lang`
// attribute is kept in step because the Ethiopic font and line-height rules key off it, and a
// screen reader needs it to pronounce the page correctly.

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { LANGUAGES, translations } from './translations';

export const LANGUAGE_STORAGE_KEY = 'stp_lang';
export const SUPPORTED_LANGUAGES = LANGUAGES;
export const SUPPORTED_CODES = LANGUAGES.map(language => language.code);
export const DEFAULT_LANGUAGE = 'en';

export function isSupportedLanguage(code) {
  return SUPPORTED_CODES.includes(code);
}

export function readStoredLanguage() {
  try {
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isSupportedLanguage(stored) ? stored : DEFAULT_LANGUAGE;
  } catch (_) {
    // Storage can be blocked by a browser policy; English is still a safe default.
    return DEFAULT_LANGUAGE;
  }
}

// One place that touches the DOM and storage, so changing the language from the header, a
// stored preference or i18next itself all leave the page in the same state.
export function applyLanguage(language) {
  const code = isSupportedLanguage(language) ? language : DEFAULT_LANGUAGE;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = code;
    document.documentElement.dataset.lang = code;
  }
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, code);
  } catch (_) { /* a blocked storage still gets the translated UI */ }
  return code;
}

export function currentLanguage() {
  const active = i18n.resolvedLanguage || i18n.language || DEFAULT_LANGUAGE;
  return isSupportedLanguage(active) ? active : DEFAULT_LANGUAGE;
}

export function changeLanguage(language) {
  if (!isSupportedLanguage(language)) return currentLanguage();
  if (i18n.language !== language) i18n.changeLanguage(language);
  return applyLanguage(language);
}

const resources = Object.fromEntries(
  SUPPORTED_CODES.map(code => [code, { translation: translations[code] }])
);

const initialLanguage = readStoredLanguage();

i18n
  .use(initReactI18next)
  .init({
    resources,
    lng: initialLanguage,
    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: SUPPORTED_CODES,
    defaultNS: 'translation',
    interpolation: { escapeValue: false },
    returnNull: false,
    initImmediate: false
  });

// Any change, including one made through i18next directly, is persisted and reflected on <html>.
i18n.on('languageChanged', language => applyLanguage(language));
applyLanguage(initialLanguage);

export default i18n;
