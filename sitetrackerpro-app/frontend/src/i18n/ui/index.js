// Interface phrases that are not part of a screen's main vocabulary.
//
// The screens are written in English, and translating them one `t('key')` at a time leaves
// a long tail of buttons, panel headings, empty states and guidance sentences in English.
// These phrases are kept keyed by the English text itself, so a component can ask for a
// translation of the words it already renders and fall back to English when no translation
// exists. Nothing keyed here is project data: names, amounts and codes never enter the table,
// so a project called "Bole Tower" stays "Bole Tower" in every language.

import i18n, { currentLanguage } from '../index';
import tigrinya from './ti';
import somali from './so';
import somaliGis from './so-gis';
import somaliTakeoff from './so-takeoff';
import somaliPanels from './so-panels';
import somaliShell from './so-shell';
import somaliDashboard from './so-dashboard';
import somaliForms2 from './so-forms2';
import somaliViewer from './so-viewer';
import somaliEditing from './so-editing';
import somaliGuide from './so-guide';
import somaliGuideSteps from './so-steps';

const somaliRows = [
  ...somali,
  ...somaliGis,
  ...somaliTakeoff,
  ...somaliPanels,
  ...somaliShell,
  ...somaliDashboard,
  ...somaliForms2,
  ...somaliViewer,
  ...somaliEditing,
  ...somaliGuide,
  ...somaliGuideSteps
];

const parts = require.context('.', false, /^\.\/part\d+\.js$/);

const rows = parts
  .keys()
  .sort()
  .flatMap(key => parts(key).default);

const byLanguage = { en: new Map(), am: new Map(), om: new Map(), ti: new Map(), so: new Map() };

rows.forEach(([english, amharic, oromo]) => {
  if (!english) return;
  byLanguage.en.set(english, english);
  if (amharic) byLanguage.am.set(english, amharic);
  if (oromo) byLanguage.om.set(english, oromo);
});

// Tigrinya is kept in its own list of [English, Tigrinya] pairs so a phrase can be added
// without touching the three-column rows above; anything missing falls back to English.
tigrinya.forEach(([english, tig]) => {
  if (!english) return;
  byLanguage.en.set(english, english);
  if (tig) byLanguage.ti.set(english, tig);
});

// Somali follows the same shape: [English, Somali] pairs in its own list, English fallback.
somaliRows.forEach(([english, som]) => {
  if (!english) return;
  byLanguage.en.set(english, english);
  if (som) byLanguage.so.set(english, som);
});

export const UI_PHRASE_COUNT = rows.length + tigrinya.length + somaliRows.length;

// Screen headings are written in Title Case. Their translations are keyed by the older
// sentence-case wording, so a Title Case heading looks up its sentence-case pair in every
// language without duplicating each row.
const HEADING_ALIASES = {
  'Audit Trail': 'Audit trail',
  'Team & access': 'Team & access',
  'Team & Access': 'Team & access',
  'Infrastructure Overview': 'Infrastructure overview',
  'BIM Import': 'BIM import',
  'Field Survey': 'Field survey',
  'Digital Twin': 'Digital twin',
  '3D Viewer': '3D viewer',
  'Quantity Survey': 'Quantity survey',
  'Progress & Budget': 'Progress & budget',
  'Machinery & Fleet': 'Machinery & fleet',
  'Project Details': 'Project details',
  'Create Project': 'Create project',
  'Payment Certificates': 'Payment certificates',
  'Contract Terms': 'Contract terms',
  'Fayda Sign-Off': 'Fayda sign-off',
  'Measurement Register': 'Measurement register',
  'Programme Schedule': 'Programme schedule',
  'MoR Tax Audit': 'MoR tax audit',
  'API Webhooks': 'API webhooks',
  'Project Guide': 'Project guide'
};

// Language changes re-render the shell (it subscribes through useTranslation), and every
// screen below it re-renders with it, so this reads the live language rather than caching.
export function tr(text) {
  if (typeof text !== 'string' || text === '') return text;
  const lang = currentLanguage();
  const table = byLanguage[lang] || byLanguage.en;
  if (table.has(text)) return table.get(text) || text;
  const alias = HEADING_ALIASES[text];
  // English keeps the Title Case heading as written; other languages borrow the
  // translation stored under the older sentence-case key.
  if (alias && lang !== 'en' && table.has(alias)) return table.get(alias) || text;
  return text;
}

export function hasTranslation(text) {
  const lang = currentLanguage();
  const table = byLanguage[lang];
  if (table.has(text)) return true;
  return Boolean(HEADING_ALIASES[text] && table.has(HEADING_ALIASES[text]));
}

export { i18n };
