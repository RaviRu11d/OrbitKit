# Principles and tech stack

## Goal

A browser-only viewer for space and satellite data files, built one format at a time. FITS first; ship v0.1 before starting any other format.

Target users: space science students, researchers and satellite data analysts.

## Principles

- Local-first: no backend, no uploads. The app works offline after the first load (service worker).
- Function first: barebones HTML and layout-only CSS until every parser and viewer is reliable. All colors are CSS variables from day one so dark mode later is a small change.
- Never block the UI thread and never load a multi-GB file blindly. Parsing runs in Web Workers, files are read in slices, and data is requested lazily.
- Keep native data types (int16, float64) until render time. Convert only for display.
- Coordinates are core, not polish: pixel readout and sky or map coordinates are part of v0.1 and v0.4.

## Tech stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Build | Vite | ES modules, Web Workers and WASM bundling |
| Language | TypeScript (strict) | Data contract typed once, shared by workers and UI |
| UI | Plain HTML and minimal CSS | CSS variables for all colors |
| 2D images | WebGL2 | Stretch and colormap in the fragment shader. Plain Canvas 2D first is acceptable while learning |
| 1D plots | uPlot | Fast for large scientific arrays |
| Tables | Virtualized HTML table | Renders visible rows only; reads columnar arrays |
| Offline | vite-plugin-pwa | Caches app shell and WASM binaries |
| Gzip | Browser `DecompressionStream` | For `.gz` input, no extra library |
| Tests | Vitest | Tiny fixture file per format |

## Format libraries (added per phase, not now)

| Phase | Format | Library |
| --- | --- | --- |
| 1 | FITS | Own reader using `File.slice()`; a library only for tile compression if needed |
| 2 | ECSV, CSV/TSV | js-yaml, papaparse |
| 3 | VOTable | Native `DOMParser` |
| 4 | GeoTIFF | geotiff |
| 5 | HDF5, NetCDF-4 | h5wasm, h5wasm-plugins |
| 6 | NetCDF-3 | netcdfjs |

Before using any library, check: last release date, whether it reads lazily from a `File` or `Blob`, and its bundle size. Never guess its API; read its README or type definitions in `node_modules`.
