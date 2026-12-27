import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { getSession, logout } from '../src/auth';
import { submitPilotInquiry } from '../src/api';

describe('Session and pilot inquiry helpers', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('getSession returns false when /me returns 401', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401 });
    await expect(getSession()).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/me'), expect.objectContaining({ credentials: 'include' }));
  });

  it('getSession returns true when /me returns 200', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    await expect(getSession()).resolves.toBe(true);
  });

  it('logout posts to /logout and redirects to /', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const location = { href: '' };
    // @ts-expect-error test shim
    global.window = { location };
    await logout();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/logout'), expect.objectContaining({ method: 'POST', credentials: 'include' }));
    expect(location.href).toBe('/');
    // @ts-expect-error test shim
    delete global.window;
  });

  it('submitPilotInquiry posts the form data as JSON', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const data = { name: 'A', company: 'B', role: 'Contractor', contact: 'c@d.com', location: 'Addis' };
    const res = await submitPilotInquiry(data);
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/public/pilot-inquiry'), expect.objectContaining({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    }));
  });

  it('submitPilotInquiry returns the worker response for validation errors', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'All fields are required' }) });
    const res = await submitPilotInquiry({ name: 'Only' } as any);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('All fields are required');
  });
});
