import React from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App';
import startTableLabels from './lib/tableLabels';
import { startDeviceDetection } from './device';
import { startOfflineSync } from './offline/fieldSync';
// Set up the three interface languages before the first render so no screen flashes English.
import './i18n';
import './i18n/i18n.css';
import './design.css';
// Loaded last: the connected-construction theme that re-points the tokens.
import './trimble.css';
// Print rules for every screen and the paper-sheet views; loaded last so they win in print.
import './print.css';

// Name the device the app is on (phone, tablet or computer) before the first paint, and keep
// the name current when the window is resized or the phone is turned.
startDeviceDetection();
startOfflineSync();

// Cache the app shell and static files so a field device can reopen the app without signal.
// Project data and uploads use the offline queue instead of the HTTP cache.
if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

const container = document.getElementById('root');
// "user" honours the computer's Reduce Motion setting for every motion animation.
createRoot(container).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>
);

// Phone only: copy each column heading onto its cells so a stacked row still says what each
// value means (see src/design.css, the block below 640px).
startTableLabels();
