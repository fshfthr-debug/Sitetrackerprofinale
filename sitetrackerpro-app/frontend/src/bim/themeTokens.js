// Read a design token from the active theme so the 3D scenes follow Dark
// (Highland Basalt & Survey Teal) and Light (Addis Daylight & Blueprint Slate)
// together with the rest of the screen.

export function readThemeToken(name, fallback = '') {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  try {
    const root = document.documentElement;
    const value = window.getComputedStyle(root).getPropertyValue(name).trim();
    return value || fallback;
  } catch (err) {
    return fallback;
  }
}

// Semantic engineering colours used by the 3D materials and element highlights.
export function readBimSteel(fallback = '#38BDF8') {
  return readThemeToken('--bim-steel', fallback);
}

export function readBimConcrete(fallback = '#94A3B8') {
  return readThemeToken('--bim-concrete', fallback);
}
