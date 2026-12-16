# Phase 0: App shell, contract and worker pipeline

Goal: drop any file, identify it, and route it without freezing the UI. No format parsing in this phase.

## Folder structure

```text
/src
  /core
    fileRouter.ts       # Extension + magic bytes + content sniffing; decides format once
    workerManager.ts    # Worker lifecycle, request/response, Transferables, reset on new file
    dataContract.ts     # Lazy data contract types (see docs/01-data-contract.md)
  /parsers              # One adapter per format (empty for now)
  /workers
    parse.worker.ts     # Worker entry that wraps the parsers
  /viewers              # Format-agnostic UI components (empty for now)
  /utils                # stretch, colormaps, wcs, exportImage (empty for now)
  main.ts               # Entry point and state wiring
  style.css             # Layout only; colors as CSS variables
/tests
  /fixtures             # Tiny sample files
  *.test.ts
index.html
```

## Skeleton

- [ ] Vite + TypeScript (strict) project with the folder structure above.
- [ ] `index.html` with a three-pane layout: left tree, center viewer, right metadata.
- [ ] `src/style.css`: flexbox or grid layout only; all colors as CSS variables on `:root`.
- [ ] `src/core/dataContract.ts` copied from docs/01-data-contract.md.
- [ ] Vitest configured; `npm test` and `npm run build` both succeed.

## Router

- [ ] `fileRouter.ts` identifies the format from the first bytes plus the extension:
  - FITS: starts with `SIMPLE  =`
  - HDF5 / NetCDF-4: starts with `\x89HDF`
  - NetCDF-3: starts with `CDF\x01` or `CDF\x02`
  - TIFF: starts with `II*\x00` or `MM\x00*`
  - ECSV: text starting with `# %ECSV`
  - VOTable: XML containing `<VOTABLE`
  - CSV / TSV: text fallback by extension and delimiter detection
  - gzip: starts with `\x1f\x8b` (decompress with `DecompressionStream`, then route the result)
- [ ] NetCDF-3 versus NetCDF-4 is decided here, once.
- [ ] Returns a clear "unsupported or unrecognized" result instead of throwing.
- [ ] Vitest tests using small byte arrays built inside the tests.

## Workers

- [ ] `workerManager.ts`: creates the worker, sends requests, receives responses, and terminates and recreates the worker when a new file is dropped.
- [ ] `parse.worker.ts`: for now only returns the detected format and file name.
- [ ] Drag-and-drop and file picker input in `main.ts`.
- [ ] Loading indicator while a request is running.
- [ ] Error banner that shows a clear message when something fails.

## Offline

- [ ] `vite-plugin-pwa` configured to cache the app shell (and later WASM files).
- [ ] Verify: run `npm run build` and `npm run preview`, load the page once, then turn on offline mode in browser dev tools and reload. The app must still load.

## Done when

`npm run build` and `npm test` pass, dropping any file shows its detected format, dropping a second file resets cleanly, and the built app loads offline.
