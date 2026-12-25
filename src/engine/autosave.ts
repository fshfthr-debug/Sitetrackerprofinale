/**
 * Autosave and drawing recovery.
 * The open drawing tabs are saved to localStorage at a fixed interval and
 * restored on the next start. Corrupted autosave data is discarded safely.
 */
import type { DrawingEngine } from './engine';
import { documentFromNative, serializeDocument } from './core/native';

const AUTOSAVE_KEY = 'stp.engine.autosave.v1';

interface AutosavePayload {
  savedAt: string;
  activeSessionId: string | null;
  drawings: unknown[];
  activeIndex: number;
}

export function saveAutosave(engine: DrawingEngine): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!engine.sessions.length) return;
    const activeIndex = engine.sessions.findIndex((s) => s.id === engine.activeSessionId);
    const payload: AutosavePayload = {
      savedAt: new Date().toISOString(),
      activeSessionId: engine.activeSessionId,
      drawings: engine.sessions.map((s) => serializeDocument(s.doc)),
      activeIndex: activeIndex < 0 ? 0 : activeIndex,
    };
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(payload));
  } catch {
    // storage full or unavailable: autosave is best-effort
  }
}

export function clearAutosave(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    // ignore
  }
}

/** Restore autosaved drawings into the engine. Returns the number restored. */
export function restoreAutosave(engine: DrawingEngine): { restored: number; warnings: string[] } {
  const warnings: string[] = [];
  try {
    if (typeof localStorage === 'undefined') return { restored: 0, warnings };
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return { restored: 0, warnings };
    let payload: AutosavePayload;
    try {
      payload = JSON.parse(raw) as AutosavePayload;
    } catch {
      clearAutosave();
      warnings.push('Autosave data was corrupted and was discarded.');
      return { restored: 0, warnings };
    }
    if (!payload || !Array.isArray(payload.drawings)) {
      clearAutosave();
      return { restored: 0, warnings };
    }
    let restored = 0;
    let activeIndex = 0;
    payload.drawings.forEach((rawDoc, idx) => {
      try {
        const { doc, warnings: docWarnings } = documentFromNative(rawDoc);
        const s = engine.addSession(doc, false);
        if (idx === payload.activeIndex) activeIndex = engine.sessions.indexOf(s);
        restored++;
        for (const w of docWarnings) warnings.push(w);
      } catch (err) {
        warnings.push(`Could not restore a drawing: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
    if (restored > 0) {
      const target = engine.sessions[Math.max(0, Math.min(activeIndex, engine.sessions.length - 1))];
      if (target) engine.activateSession(target.id);
      engine.log(`Restored ${restored} autosaved drawing(s).`);
    }
    return { restored, warnings };
  } catch {
    clearAutosave();
    return { restored: 0, warnings };
  }
}
