import { useSyncExternalStore } from 'react';
import { DrawingEngine } from './engine/engine';

/** Shared engine instance for the application. */
export const engine = new DrawingEngine();

export function useEngineVersion(): number {
  return useSyncExternalStore(
    engine.subscribe,
    () => engine.version,
    () => engine.version,
  );
}
