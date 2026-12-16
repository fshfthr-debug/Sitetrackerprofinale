import React from 'react';

// SiteTrackerPro vector mark: an isometric 3D cube inside a survey reticle, with a
// GIS target node. Engineering Orange (#F97316) carries the built form, Intelligence
// Green (#10B981) carries the survey and location geometry. The PNG artwork in
// public/logo-mark.png and public/logo-icon.png stays as the fallback for print and
// older screens; this component is reusable anywhere an inline SVG is needed.
export default function SiteTrackerProLogo({
  size = 40,
  className = '',
  title = 'SiteTrackerPro',
  decorative = false
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative ? 'true' : undefined}
      aria-label={decorative ? undefined : title}
      focusable="false"
    >
      {!decorative && <title>{title}</title>}
      <rect width="64" height="64" rx="14" fill="#0D2429"/>
      <g fill="none" stroke="#10B981" strokeWidth="2" strokeLinecap="round">
        <circle cx="32" cy="33" r="22" strokeOpacity=".55"/>
        <path d="M32 5v8M32 53v6M4 33h8M52 33h8" strokeOpacity=".8"/>
      </g>
      <g stroke="#F97316" strokeWidth="2.4" strokeLinejoin="round">
        <path d="M32 13l15 8-15 8-15-8z" fill="#F97316" fillOpacity=".22"/>
        <path d="M17 21v17l15 8V29z" fill="#F97316" fillOpacity=".1"/>
        <path d="M47 21v17l-15 8V29z" fill="#F97316" fillOpacity=".16"/>
        <path d="M32 29v17" strokeOpacity=".55"/>
      </g>
      <circle cx="47" cy="16" r="7" fill="#0D2429" stroke="#10B981" strokeWidth="2"/>
      <circle cx="47" cy="16" r="2.4" fill="#10B981"/>
      <path d="M47 7v3M47 22v3M38 16h3M53 16h3" stroke="#10B981" strokeWidth="1.6" strokeLinecap="round"/>
    </svg>
  );
}
