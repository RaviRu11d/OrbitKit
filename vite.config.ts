import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

// geotiff lazily imports zstddec, whose WASM payload would otherwise be
// bundled and violate the app's strict CSP / zero-WASM guarantee.
const zstdStubPlugin = {
  name: 'zstddec-stub',
  enforce: 'pre' as const,
  resolveId(id: string): string | null {
    return id === 'zstddec' || id === 'zstddec/stream' ? '\0zstddec-stub' : null;
  },
  load(id: string): string | null {
    if (id !== '\0zstddec-stub') return null;
    return 'export class ZSTDDecoder {\n' +
      '  async init() { throw new Error("Zstandard decoding is not supported in this build."); }\n' +
      '  decode() { throw new Error("Zstandard decoding is not supported in this build."); }\n' +
      '}';
  },
};

export default defineConfig({
  plugins: [
    zstdStubPlugin,
    VitePWA({
      registerType: 'autoUpdate',
      // Production only: never build/serve a service worker in dev.
      devOptions: { enabled: false },
      // Register manually in src/main.ts via the plugin's virtual module
      // instead of letting the plugin inject a script into index.html.
      injectRegister: false,
      manifest: {
        name: 'Space Viewer',
        short_name: 'SpaceView',
        display: 'standalone',
        // No icons for now (add later via pwa-assets or manually).
      },
      workbox: {
        globPatterns: ['**/*.{html,js,css,wasm,svg,fits,csv,ecsv,parquet,vot,tif,h5,nc}'],
      },
    }),
  ],
  worker: {
    plugins: () => [zstdStubPlugin],
  },
  test: {
    // Phase 0 skeleton: no test files yet; keep npm test green
    // until the parser phases add real tests.
    passWithNoTests: true,
  },
});
