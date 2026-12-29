/**
 * GeoPackage (SQLite) loader for the browser: sql.js with its WASM module bundled by Vite.
 */
import type { SqlJsStatic } from 'sql.js';
import { parseGeoPackageDatabase, type GeoPackageParseResult } from './gisFormats';

let sqlPromise: Promise<SqlJsStatic> | null = null;

/** Load sql.js and its WASM module only when a GeoPackage is imported. */
function loadSqlJs(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      const [mod, wasm] = await Promise.all([
        import('sql.js'),
        import('sql.js/dist/sql-wasm.wasm?url'),
      ]);
      const initSqlJs = mod.default;
      const wasmUrl = wasm.default;
      return initSqlJs({ locateFile: (file: string) => (file.endsWith('.wasm') ? wasmUrl : file) });
    })();
  }
  return sqlPromise;
}

/** Open a GeoPackage buffer with sql.js and read its feature tables. */
export async function parseGeoPackageBytes(
  buffer: ArrayBuffer | Uint8Array,
  fallbackName = 'GeoPackage',
): Promise<GeoPackageParseResult> {
  const SQL = await loadSqlJs();
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const db = new SQL.Database(bytes);
  try {
    return parseGeoPackageDatabase(
      {
        exec: (sql: string) =>
          db.exec(sql).map((r) => ({ columns: r.columns, values: r.values as unknown[][] })),
      },
      fallbackName,
    );
  } finally {
    db.close();
  }
}
