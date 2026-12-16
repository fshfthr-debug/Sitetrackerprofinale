// ============================================================================
// Shared save / sync state for the application bar.
//
// Any editable form can register a pending edit here. The app bar shows the
// badge beside the project selector: "All changes saved" when nothing is
// pending, "Unsaved changes — Save" when at least one form has edits that have
// not been stored yet. Ctrl+S / Cmd+S (and the Save button) asks every pending
// form to save its own work through the same code path as its own Save button.
// ============================================================================

const pending = new Map();
const listeners = new Set();
let saving = false;
let lastMessage = '';

function snapshot() {
  return {
    pending: Array.from(pending.entries()).map(([key, edit]) => ({ key, label: edit.label || key })),
    count: pending.size,
    unsaved: pending.size > 0,
    saving,
    lastMessage
  };
}

function emit() {
  const next = snapshot();
  listeners.forEach(listener => {
    try { listener(next); } catch (err) { /* one bad subscriber must not break the rest */ }
  });
}

export function getSyncStatus() {
  return snapshot();
}

export function subscribeSyncStatus(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Register (or replace) a pending edit. A null edit clears the entry.
export function registerPendingEdit(key, edit) {
  if (!key) return;
  if (!edit || typeof edit.save !== 'function') {
    if (pending.delete(key)) emit();
    return;
  }
  const previous = pending.get(key);
  if (previous && previous.label === edit.label && previous.save === edit.save) return;
  pending.set(key, { label: edit.label || key, save: edit.save });
  emit();
}

export function clearPendingEdit(key) {
  if (pending.delete(key)) emit();
}

export function setSyncMessage(message) {
  lastMessage = message || '';
  emit();
}

// Save every pending form. Each form's save handler does its own validation and
// request; a failure keeps the entry pending so the operator can fix it and try
// again. Returns { ok, saved, failed, error }.
export async function runGlobalSave() {
  if (saving) return { ok: false, saved: 0, failed: 0, error: 'A save is already running.' };
  if (pending.size === 0) {
    lastMessage = '';
    emit();
    return { ok: true, saved: 0, failed: 0, error: '' };
  }

  saving = true;
  emit();
  const entries = Array.from(pending.entries());
  let saved = 0;
  let failed = 0;
  let error = '';
  const labels = [];

  for (const [key, edit] of entries) {
    try {
      await edit.save();
      pending.delete(key);
      saved += 1;
    } catch (err) {
      failed += 1;
      error = (err && err.message) || 'Could not save.';
      labels.push(edit.label || key);
      break;
    }
  }

  saving = false;
  lastMessage = failed > 0
    ? 'Could not save: ' + labels.join(', ')
    : 'All changes saved';
  emit();
  return { ok: failed === 0, saved, failed, error };
}
