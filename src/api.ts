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
