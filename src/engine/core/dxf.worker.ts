/// <reference lib="webworker" />
/** Web Worker that parses large DXF text off the main thread. */
import { importDXF } from './dxf';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<{ text: string }>) => {
  try {
    ctx.postMessage({ ok: true, result: importDXF(event.data.text) });
  } catch (err) {
    ctx.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
