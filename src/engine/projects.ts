/**
 * Project persistence adapters.
 *
 * LocalProjectAdapter stores drawings in the browser (localStorage) and needs
 * no backend. HttpProjectAdapter connects to the existing SiteTrackerPro
 * backend through a small JSON API:
 *
 *   GET    {base}/api/projects                              -> ProjectInfo[] | { projects: ProjectInfo[] }
 *   GET    {base}/api/projects/:projectId/drawings          -> SavedDrawingSummary[] | { drawings: ... }
 *   GET    {base}/api/projects/:projectId/drawings/:id      -> NativeDrawing JSON
 *   PUT    {base}/api/projects/:projectId/drawings/:id      -> SavedDrawingSummary (body: NativeDrawing JSON)
 *
 * Set VITE_API_BASE to enable the HTTP adapter (for example "/api" proxy base).
 */
import type { NativeDrawing } from './core/native';
import { nowIso } from './core/ids';

export interface ProjectInfo {
  id: string;
  name: string;
  description?: string;
}

export interface SavedDrawingSummary {
  id: string;
  name: string;
  updatedAt: string;
}

export interface ProjectAdapter {
  name: string;
  listProjects(): Promise<ProjectInfo[]>;
  listDrawings(projectId: string): Promise<SavedDrawingSummary[]>;
  loadDrawing(projectId: string, drawingId: string): Promise<unknown>;
  saveDrawing(projectId: string, drawing: NativeDrawing): Promise<SavedDrawingSummary>;
}

// ---- Local adapter --------------------------------------------------------

interface LocalStore {
  drawings: Record<string, Record<string, NativeDrawing>>;
}

const LOCAL_KEY = 'stp.engine.projects.v1';

export class LocalProjectAdapter implements ProjectAdapter {
  name = 'Local workspace';

  private read(): LocalStore {
    try {
      if (typeof localStorage === 'undefined') return { drawings: {} };
      const raw = localStorage.getItem(LOCAL_KEY);
      if (!raw) return { drawings: {} };
      const parsed = JSON.parse(raw) as LocalStore;
      if (parsed && typeof parsed === 'object' && parsed.drawings && typeof parsed.drawings === 'object') {
        return parsed;
      }
    } catch {
      // corrupted local storage: start clean
    }
    return { drawings: {} };
  }

  private write(store: LocalStore): void {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LOCAL_KEY, JSON.stringify(store));
  }

  async listProjects(): Promise<ProjectInfo[]> {
    return [{ id: 'local', name: 'Local workspace', description: 'Drawings saved in this browser' }];
  }

  async listDrawings(projectId: string): Promise<SavedDrawingSummary[]> {
    const store = this.read();
    const bucket = store.drawings[projectId] ?? {};
    return Object.values(bucket)
      .map((d) => ({ id: d.id, name: d.name, updatedAt: d.savedAt }))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  async loadDrawing(projectId: string, drawingId: string): Promise<unknown> {
    const store = this.read();
    const d = store.drawings[projectId]?.[drawingId];
    if (!d) throw new Error('Drawing not found in local workspace.');
    return d;
  }

  async saveDrawing(projectId: string, drawing: NativeDrawing): Promise<SavedDrawingSummary> {
    const store = this.read();
    store.drawings[projectId] = store.drawings[projectId] ?? {};
    const saved: NativeDrawing = { ...drawing, savedAt: drawing.savedAt || nowIso() };
    store.drawings[projectId][drawing.id] = saved;
    this.write(store);
    return { id: saved.id, name: saved.name, updatedAt: saved.savedAt };
  }
}

// ---- HTTP adapter ---------------------------------------------------------

export class HttpProjectAdapter implements ProjectAdapter {
  name = 'SiteTrackerPro API';
  constructor(private base: string, private fetchImpl: typeof fetch = fetch) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      ...init,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`API ${res.status} ${res.statusText}${text ? `: ${text.slice(0, 200)}` : ''}`);
    }
    return (await res.json()) as T;
  }

  async listProjects(): Promise<ProjectInfo[]> {
    const data = await this.request<ProjectInfo[] | { projects: ProjectInfo[] }>('/api/projects');
    return Array.isArray(data) ? data : (data.projects ?? []);
  }

  async listDrawings(projectId: string): Promise<SavedDrawingSummary[]> {
    const data = await this.request<SavedDrawingSummary[] | { drawings: SavedDrawingSummary[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/drawings`,
    );
    return Array.isArray(data) ? data : (data.drawings ?? []);
  }

  async loadDrawing(projectId: string, drawingId: string): Promise<unknown> {
    return this.request<unknown>(
      `/api/projects/${encodeURIComponent(projectId)}/drawings/${encodeURIComponent(drawingId)}`,
    );
  }

  async saveDrawing(projectId: string, drawing: NativeDrawing): Promise<SavedDrawingSummary> {
    const saved = await this.request<SavedDrawingSummary>(
      `/api/projects/${encodeURIComponent(projectId)}/drawings/${encodeURIComponent(drawing.id)}`,
      { method: 'PUT', body: JSON.stringify(drawing) },
    );
    return {
      id: saved?.id ?? drawing.id,
      name: saved?.name ?? drawing.name,
      updatedAt: saved?.updatedAt ?? drawing.savedAt,
    };
  }
}

export function createProjectAdapter(): ProjectAdapter {
  const base =
    typeof import.meta !== 'undefined' && import.meta.env ? (import.meta.env.VITE_API_BASE as string | undefined) : undefined;
  if (base) return new HttpProjectAdapter(base);
  return new LocalProjectAdapter();
}
