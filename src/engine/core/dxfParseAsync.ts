/**
 * Parse DXF text in a Web Worker so large files do not block the UI.
 * Falls back to synchronous parsing when Worker is unavailable (Node tests).
 */
import { importDXF, type DxfImportResult } from './dxf';

export function parseDxfAsync(text: string): Promise<DxfImportResult> {
  const parseHere = () => {
    try {
      return Promise.resolve(importDXF(text));
    } catch (err) {
      return Promise.reject(err);
    }
  };
  if (typeof Worker === 'undefined') return parseHere();

  return new Promise<DxfImportResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./dxf.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      parseHere().then(resolve, reject);
      return;
    }
    worker.onmessage = (event: MessageEvent<{ ok: boolean; result?: DxfImportResult; error?: string }>) => {
      const { ok, result, error } = event.data;
      worker.terminate();
      if (ok && result) resolve(result);
      else reject(new Error(error || 'DXF worker failed.'));
    };
    // A worker load or runtime failure falls back to the main thread.
    worker.onerror = () => {
      worker.terminate();
      parseHere().then(resolve, reject);
    };
    worker.postMessage({ text });
  });
}
