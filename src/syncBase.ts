export const SYNC_BASE =
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SYNC_URL) ||
  'https://sitetrackerpro-sync.sitetrackerpro.workers.dev';
