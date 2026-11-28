import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
// Set up the three interface languages before the first render so no screen flashes English.
import './i18n';
import './i18n/i18n.css';
import './design.css';
// Loaded last: the connected-construction theme that re-points the tokens.
import './trimble.css';

const container = document.getElementById('root');
createRoot(container).render(<App />);
