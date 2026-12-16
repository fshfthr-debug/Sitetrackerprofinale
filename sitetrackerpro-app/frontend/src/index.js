import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import startTableLabels from './lib/tableLabels';
import { startDeviceDetection } from './device';
// Set up the three interface languages before the first render so no screen flashes English.
import './i18n';
import './i18n/i18n.css';
import './design.css';
// Loaded last: the connected-construction theme that re-points the tokens.
import './trimble.css';

// Name the device the app is on (phone, tablet or computer) before the first paint, and keep
// the name current when the window is resized or the phone is turned.
startDeviceDetection();

const container = document.getElementById('root');
createRoot(container).render(<App />);

// Phone only: copy each column heading onto its cells so a stacked row still says what each
// value means (see src/design.css, the block below 640px).
startTableLabels();
