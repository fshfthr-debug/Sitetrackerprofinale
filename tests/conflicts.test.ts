import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fetchConflicts, resolveConflict } from '../src/api';

describe('Conflict helpers', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetchConflicts calls the conflicts endpoint with projectId', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    await fetchConflicts('proj1');
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/conflicts?projectId=proj1'), expect.objectContaining({ method: 'GET', credentials: 'include' }));
  });

  it('resolveConflict posts action and merged payload', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    const merged = { id: 'c1', value: 5 };
    await resolveConflict('proj1', 'c1', 'merge', merged);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/conflicts/resolve'), expect.objectContaining({
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj1', captureId: 'c1', action: 'merge', merged }),
    }));
  });

  it('resolveConflict omits merged for keep-server', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    await resolveConflict('proj1', 'c1', 'keep-server');
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/conflicts/resolve'), expect.objectContaining({
      body: JSON.stringify({ projectId: 'proj1', captureId: 'c1', action: 'keep-server', merged: undefined }),
    }));
  });
});