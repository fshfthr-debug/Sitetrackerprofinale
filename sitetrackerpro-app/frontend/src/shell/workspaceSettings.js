// ============================================================================
// Workspace settings and the command bus shared by the top application bar and
// the GIS workstation.
//
// Kept in a module rather than React context so that the top bar (outside the
// map component) can switch basemaps, themes and tools, and so a menu command
// issued while the GIS screen is mounting is not lost: it waits in
// `pendingGisCommand` until the workspace consumes it.
// ============================================================================

// v3: the interface and the GIS studio are both dark, so the studio opens dark to
// match. The theme switch still works and still persists once an operator picks
// something.
const STORAGE_KEY = 'stp.workspace.settings.v3';

export const CRS_CHOICES = [
  { value: 'EPSG:32637', label: 'EPSG:32637 — WGS 84 / UTM zone 37N' },
  { value: 'EPSG:32638', label: 'EPSG:32638 — WGS 84 / UTM zone 38N' },
  { value: 'EPSG:4326', label: 'EPSG:4326 — WGS 84 (latitude / longitude)' }
];

const DEFAULTS = {
  gisTheme: 'dark',
  basemap: 'dark',
  defaultCrs: 'EPSG:32637',
  vatPercent: '15',
  withholdingPercent: '2',
  retentionPercent: '5',
  currency: 'ETB',
  // Personal preferences (stored per device workspace).
  displayName: '',
  professionalTitle: '',
  defaultLanding: 'dashboard',
  coordinateFormat: 'utm',
  // Notification preferences.
  notifyHighRisk: true,
  highRiskThreshold: '70',
  notifyIpcApproval: true,
  notifyFieldEvidence: true,
  // Engineering defaults.
  defaultClashClearance: '15',
  wasteFactor: '5'
};

const CRS_CODES = CRS_CHOICES.map(choice => choice.value);

function readStored() {
  if (typeof window === 'undefined') return { ...DEFAULTS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    const text = value => (value === null || value === undefined || value === '' ? null : String(value));
    return {
      gisTheme: parsed.gisTheme === 'light' ? 'light' : 'dark',
      basemap: typeof parsed.basemap === 'string' && parsed.basemap ? parsed.basemap : DEFAULTS.basemap,
      defaultCrs: CRS_CODES.includes(parsed.defaultCrs) ? parsed.defaultCrs : DEFAULTS.defaultCrs,
      vatPercent: text(parsed.vatPercent) ?? DEFAULTS.vatPercent,
      withholdingPercent: text(parsed.withholdingPercent) ?? DEFAULTS.withholdingPercent,
      retentionPercent: text(parsed.retentionPercent) ?? DEFAULTS.retentionPercent,
      currency: typeof parsed.currency === 'string' && parsed.currency ? parsed.currency : DEFAULTS.currency,
      displayName: typeof parsed.displayName === 'string' ? parsed.displayName.slice(0, 80) : DEFAULTS.displayName,
      professionalTitle: typeof parsed.professionalTitle === 'string' ? parsed.professionalTitle.slice(0, 80) : DEFAULTS.professionalTitle,
      defaultLanding: parsed.defaultLanding === 'gis' ? 'gis' : 'dashboard',
      coordinateFormat: parsed.coordinateFormat === 'latlng' ? 'latlng' : 'utm',
      notifyHighRisk: parsed.notifyHighRisk !== false,
      highRiskThreshold: text(parsed.highRiskThreshold) ?? DEFAULTS.highRiskThreshold,
      notifyIpcApproval: parsed.notifyIpcApproval !== false,
      notifyFieldEvidence: parsed.notifyFieldEvidence !== false,
      defaultClashClearance: text(parsed.defaultClashClearance) ?? DEFAULTS.defaultClashClearance,
      wasteFactor: text(parsed.wasteFactor) ?? DEFAULTS.wasteFactor
    };
  } catch (err) {
    return { ...DEFAULTS };
  }
}

let state = readStored();
const listeners = new Set();
const commandListeners = new Set();
let pendingGisCommand = null;

export function getWorkspaceSettings() {
  return state;
}

export function subscribeWorkspaceSettings(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateWorkspaceSettings(patch) {
  state = { ...state, ...patch };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      // Private mode can refuse writes; the in-memory value still applies.
    }
  }
  listeners.forEach(listener => {
    try { listener(state); } catch (err) { /* one bad subscriber must not break the rest */ }
  });
  return state;
}

// Commands are short strings understood by the GIS workspace:
//   tool:measure-distance | tool:draw-polygon | tool:cut-fill | tool:clash ...
//   panel:layers | panel:import | panel:analysis | panel:table | panel:ethiopia
//   map:fit | map:print | export:geojson | export:csv
export function sendGisCommand(command, payload = null) {
  if (!command) return;
  if (commandListeners.size === 0) {
    pendingGisCommand = { command, payload };
    return;
  }
  commandListeners.forEach(listener => {
    try { listener(command, payload); } catch (err) { /* ignore a broken listener */ }
  });
}

export function subscribeGisCommands(listener) {
  commandListeners.add(listener);
  return () => commandListeners.delete(listener);
}

export function consumePendingGisCommand() {
  const pending = pendingGisCommand;
  pendingGisCommand = null;
  return pending;
}
