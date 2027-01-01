# OrbitKit

A local-first scientific file inspector that runs entirely in the browser. Inspect FITS, GeoTIFF, ECSV, CSV/TSV, Parquet, VOTable, HDF5, and NetCDF files with zero uploads, zero WebAssembly, and full offline PWA support.

<!-- Replace once deployed -->
**Live App:** `https://orbitkit.pages.dev`

<picture>
  <!-- <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png" /> -->
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/dashboard-light.png" />
  <img alt="OrbitKit dashboard showing 8 scientific format instruments and local file workbench" src="docs/screenshots/dashboard-light.png" />
</picture>

## Supported Formats

| Format | Extensions | Capabilities |
| :--- | :--- | :--- |
| **FITS** | `.fits`, `.fit`, `.fts`, `.fz`, `.gz` | 2D images, 3D cubes, spectra, WCS coordinates, headers, binary tables |
| **GeoTIFF** | `.tif`, `.tiff`, `.geotiff` | Lazy COGs, DEM elevation rasters, stretch/colormaps, NoData masking, CRS/EPSG & GeoKeys |
| **ECSV** | `.ecsv` | Astropy Enhanced CSV, YAML metadata, physical units, schema, filtering, 2D plots |
| **CSV / TSV** | `.csv`, `.tsv`, `.tab`, `.txt` | Delimiter detection, pagination, filtering, column stats, 2D plots, CSV export |
| **Parquet** | `.parquet`, `.pq` | Lazy footer & row-group reading, 19-digit int64/uint64 string precision, column stats |
| **VOTable** | `.vot`, `.votable`, `.xml` | Multi-table IVOA 1.4 catalogs, UCDs, units, COOSYS, PARAM metadata, 2D plots |
| **HDF5** | `.h5`, `.hdf5`, `.he5` | Nested group tree, attributes, 1D tables, 2D rasters, 3D cube slices |
| **NetCDF** | `.nc`, `.nc4` | NetCDF-3 & NetCDF-4 dimensions, variables, attributes, unlimited records |

## Workspace Views

### WebGL2 Raster & Metadata Inspection
Stretch intervals, colormaps, live pixel/coordinate readouts (`Lon`/`Lat` & WCS), and collapsible `FILES` and `METADATA` sidebars.

![GeoTIFF raster viewer with expanded spatial reference metadata](docs/screenshots/workspace-image-dark.png)

### Interactive 2D Plotting
Scatter and line plots directly from tabular catalogs with hover crosshairs, log axes, error bars, and PNG/SVG export.

![Dark mode 2D scatter plot with interactive crosshair tooltip](docs/screenshots/workspace-plot-dark.png)

### Tabular Catalogs & Warm Archival Stone Light Mode
Unit-aware table inspection with live row filtering and a low-glare daylight theme alongside matte obsidian dark mode.

![Light mode ECSV table viewer showing asteroid taxonomy catalog](docs/screenshots/workspace-table-light.png)

## Why Local-Only & Zero WASM?

- **100% client-side:** Every byte is parsed locally in your browser. Zero server uploads and zero external network calls.
- **Pure JavaScript / TypeScript + WebGL2:** No WebAssembly binaries to fetch or sandbox, paired with a strict Content Security Policy.
- **Offline ready:** Bundled sample datasets (click `[Sample]` on any dashboard card) and application assets are precached for offline inspection.

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` | Open command palette (instruments, samples, theme, layout) |
| `[` | Toggle `FILES` sidebar |
| `]` | Toggle `METADATA` sidebar |
| `←` / `→` (on splitter) | Resize sidebar (`Shift` for larger step, `Home` or double-click to reset) |

## Local Development

```bash
npm install
npm run dev