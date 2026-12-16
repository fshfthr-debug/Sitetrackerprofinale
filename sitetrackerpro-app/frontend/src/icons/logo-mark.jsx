import React from 'react';
import LogoWithFallback from './LogoWithFallback';

// Full SiteTracker Pro mark, used on the sign-in screen and workspace brand.
// The inline SVG is the live mark; public/logo-mark.png stays as the fallback
// for browsers that cannot draw SVG.
export default function LogoMark({ className = '' }) {
  return (
    <LogoWithFallback
      className={className}
      fallbackSrc={`${process.env.PUBLIC_URL}/logo-mark.png`}
      size={48}
    />
  );
}
