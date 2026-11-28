import React from 'react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES, changeLanguage, currentLanguage } from './index';

// The `EN | አማ | ORO` pill. Three one-word targets fit the top bar at every width, and each
// button is a real button so a keyboard or screen-reader user can change the language too.
export default function LanguageSwitcher({ className = '' }) {
  const { t } = useTranslation();
  const active = currentLanguage();

  return (
    <div className={`lang-switch${className ? ` ${className}` : ''}`} role="group" aria-label={t('lang.label')}>
      {SUPPORTED_LANGUAGES.map(language => (
        <button
          key={language.code}
          type="button"
          className={`lang-switch-option${active === language.code ? ' active' : ''}`}
          onClick={() => changeLanguage(language.code)}
          aria-pressed={active === language.code}
          title={language.name}
          lang={language.code}
        >
          {language.label}
        </button>
      ))}
    </div>
  );
}
