import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  test: {
    // Phase 0 skeleton: no test files yet; keep npm test green
    // until the parser phases add real tests.
    passWithNoTests: true,
  },
  plugins: [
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
        globPatterns: ['**/*.{html,js,css,wasm,svg,fits,csv,ecsv,parquet,vot}'],
      },
    }),
  ],
});