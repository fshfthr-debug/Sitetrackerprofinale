import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES, changeLanguage, currentLanguage } from './index';

// One button instead of a row of pills: the top bar shows the language in use and opens the
// full list on click. The menu is positioned from the button's own rectangle and rendered
// fixed, so it is never clipped by the bar it sits in.
export default function LanguageSwitcher({ className = '' }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState(null);
  const wrapRef = useRef(null);
  const buttonRef = useRef(null);
  const active = currentLanguage();
  const current = SUPPORTED_LANGUAGES.find(language => language.code === active) || SUPPORTED_LANGUAGES[0];

  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    const onPointerDown = event => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false);
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        setOpen(false);
        if (buttonRef.current) buttonRef.current.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    setAnchor({ top: Math.round(rect.bottom + 6), right: Math.max(8, Math.round(window.innerWidth - rect.right)) });
  }, [open]);

  return (
    <div className={`lang-switch${className ? ` ${className}` : ''}`} ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className="lang-switch-btn"
        onClick={() => setOpen(value => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t('lang.label')}: ${current.name}`}
        title={`${t('lang.label')} — ${current.name}`}
      >
        <span className="lang-switch-code" lang={current.code}>{current.label}</span>
        <span className="lang-switch-caret" aria-hidden="true">▾</span>
      </button>

      {open && anchor && (
        <div
          className="lang-switch-menu"
          role="menu"
          aria-label={t('lang.label')}
          style={{ top: `${anchor.top}px`, right: `${anchor.right}px` }}
        >
          {SUPPORTED_LANGUAGES.map(language => (
            <button
              key={language.code}
              type="button"
              role="menuitemradio"
              aria-checked={active === language.code}
              className={`lang-switch-item${active === language.code ? ' active' : ''}`}
              lang={language.code}
              onClick={() => {
                changeLanguage(language.code);
                setOpen(false);
              }}
            >
              <span className="lang-switch-item-name">{language.name}</span>
              <span className="lang-switch-item-code">{language.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
