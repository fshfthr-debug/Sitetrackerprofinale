/// <reference types="node" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    base: env.VITE_BASE_PATH || '/',
    plugins: [react()],
    server: { host: '127.0.0.1', port: 5173 },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules')) {
              if (id.includes('react') || id.includes('react-dom')) return 'react';
              if (id.includes('three')) return 'three';
              if (id.includes('geotiff') || id.includes('proj4')) return 'geo';
            }
            // Keep the GeoPackage loader out of the main engine chunk so sql.js loads only on import.
            if (id.includes('/src/engine/core/geoPackage')) return undefined;
            if (id.includes('/src/engine/')) return 'engine';
            if (id.includes('/src/render/')) return 'render';
            if (id.includes('/src/components/')) return 'ui';
          },
        },
      },
    },
  };
});
