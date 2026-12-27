import { SYNC_BASE } from './syncBase';

export type PilotInquiry = {
  name: string;
  company: string;
  role: string;
  contact: string;
  location: string;
};

export async function submitPilotInquiry(data: PilotInquiry): Promise<Response> {
  return fetch(`${SYNC_BASE}/api/public/pilot-inquiry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
}

export async function fetchConflicts(projectId: string): Promise<Response> {
  return fetch(`${SYNC_BASE}/conflicts?projectId=${encodeURIComponent(projectId)}`, {
    method: 'GET',
    credentials: 'include',
  });
}

export type ConflictAction = 'keep-server' | 'keep-client' | 'merge';

export async function resolveConflict(
  projectId: string,
  captureId: string,
  action: ConflictAction,
  merged?: unknown,
): Promise<Response> {
  return fetch(`${SYNC_BASE}/conflicts/resolve`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId, captureId, action, merged }),
  });
}
