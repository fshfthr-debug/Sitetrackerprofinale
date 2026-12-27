import { SYNC_BASE } from './syncBase';

export async function getSession(): Promise<boolean> {
  try {
    const res = await fetch(`${SYNC_BASE}/me`, { credentials: 'include' });
    return res.ok;
  } catch {
    return false;
  }
}

export async function logout(): Promise<void> {
  try {
    await fetch(`${SYNC_BASE}/logout`, { method: 'POST', credentials: 'include' });
  } catch {
    // Ignore network errors and still return to the landing page.
  }
      window.location.href = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/';
}
