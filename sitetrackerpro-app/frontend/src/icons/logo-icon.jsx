import React from 'react';
import LogoWithFallback from './LogoWithFallback';

// Icon-only cut of the SiteTracker Pro mark, used in the command bar and the
// Site AI drawer. The inline SVG is the live mark; public/logo-icon.png stays as
// the fallback for browsers that cannot draw SVG.
export default function LogoIcon({ className = '' }) {
  return (
    <LogoWithFallback
      className={className}
      fallbackSrc={`${process.env.PUBLIC_URL}/logo-icon.png`}
      size={40}
    />
  );
}
