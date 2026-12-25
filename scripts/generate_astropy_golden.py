#!/usr/bin/env python3
"""Generate Astropy golden-reference JSON for OrbitKit's FITS and ECSV parsers.

Reads the committed FITS fixtures (public/samples/*.fits and
tests/fixtures/*.fits) plus any extra paths given on the command line, and
writes deterministic ground truth to tests/fixtures/astropy-golden.json.

By default it also reads the ECSV sample plus tests/fixtures/ecsv_golden/*.ecsv
with astropy.table.Table.read(..., format="ascii.ecsv") and writes
tests/fixtures/ecsv_golden/astropy-ecsv-golden.json. Explicit FITS-only
invocations (extra FITS paths and/or --out without --ecsv-out) leave the
checked-in ECSV golden untouched.

Usage:
    python scripts/generate_astropy_golden.py [--out PATH] [--ecsv-out PATH]
                                              [extra.fits|extra.ecsv ...]
"""

from __future__ import annotations

import argparse
import json
import math
import warnings
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np
from astropy.io import fits
from astropy.table import Table
from astropy.wcs import WCS

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO_ROOT / "tests" / "fixtures" / "astropy-golden.json"
ECSV_FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "ecsv_golden"
DEFAULT_ECSV_OUT = ECSV_FIXTURE_DIR / "astropy-ecsv-golden.json"
MAX_SAFE_INTEGER = 2**53 - 1

DEFAULT_INPUTS = [
    REPO_ROOT / "public" / "samples" / "starfield_wcs.fits",
    REPO_ROOT / "public" / "samples" / "kepler_lightcurve.fits",
    *sorted((REPO_ROOT / "tests" / "fixtures").glob("*.fits")),
]


def default_ecsv_inputs() -> list[Path]:
    inputs = [REPO_ROOT / "public" / "samples" / "asteroid_taxonomy.ecsv"]
    if ECSV_FIXTURE_DIR.exists():
        inputs.extend(sorted(ECSV_FIXTURE_DIR.glob("*.ecsv")))
    return [path for path in inputs if path.exists()]


def rel_path(path: Path) -> str:
    try:
        return path.resolve().relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return path.resolve().as_posix()


def to_json_value(value: Any) -> Any:
    """Convert a NumPy/Astropy scalar to a JSON-safe value (NaN/Inf -> None)."""
    if value is None:
        return None
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, (np.integer, int)):
        return int(value)
    if isinstance(value, (np.floating, float)):
        number = float(value)
        return number if math.isfinite(number) else None
    if isinstance(value, (bytes, np.bytes_)):
        return bytes(value).decode("ascii", "replace").rstrip(" \x00")
    if isinstance(value, (str, np.str_)):
        return str(value).rstrip(" \x00")
    if isinstance(value, np.ndarray):
        return [to_json_value(item) for item in value]
    if isinstance(value, np.void):
        return str(value)
    return str(value)


def unique_points(points: list[tuple[int, int]]) -> list[tuple[int, int]]:
    seen: set[tuple[int, int]] = set()
    result: list[tuple[int, int]] = []
    for point in points:
        if point not in seen:
            seen.add(point)
            result.append(point)
    return result


def pixel_spots(width: int, height: int) -> list[tuple[int, int]]:
    """Four corners plus center, 0-based (x, y) with row 0 at the bottom."""
    return unique_points(
        [
            (0, 0),
            (width - 1, 0),
            (0, height - 1),
            (width - 1, height - 1),
            (width // 2, height // 2),
        ]
    )


def wcs_spots(width: int, height: int) -> list[tuple[int, int]]:
    """Center plus four inset corners, 0-based (x, y)."""
    inset = 1 if width > 2 and height > 2 else 0
    return unique_points(
        [
            (width // 2, height // 2),
            (inset, inset),
            (width - 1 - inset, inset),
            (inset, height - 1 - inset),
            (width - 1 - inset, height - 1 - inset),
        ]
    )


def snapshot_metadata(hdul: fits.HDUList) -> list[dict[str, Any]]:
    """Read header metadata and build WCS objects before touching any data.

    Astropy mutates headers in place when scaling data with BSCALE/BZERO, so
    every field used for comparisons must be captured first.
    """
    metas: list[dict[str, Any]] = []
    for index, hdu in enumerate(hdul):
        header = hdu.header
        xtension = str(header.get("XTENSION", "") or "").strip().upper()
        zimage = header.get("ZIMAGE", False)
        is_compressed = (
            index > 0
            and xtension == "BINTABLE"
            and (zimage is True or str(zimage).strip().upper() == "T")
        )
        if index == 0:
            kind = "IMAGE"
        elif xtension == "BINTABLE":
            kind = "COMPRESSED_IMAGE" if is_compressed else "BINTABLE"
        elif xtension in ("IMAGE", "TABLE"):
            kind = xtension
        else:
            kind = "UNKNOWN"

        naxis = int(header.get("NAXIS", 0) or 0)
        axes = [int(header.get(f"NAXIS{i}", 0) or 0) for i in range(1, naxis + 1)]
        bitpix: int | None = (
            int(header["BITPIX"]) if header.get("BITPIX") is not None else None
        )
        if is_compressed:
            axes = [
                int(header.get(f"ZNAXIS{i}", 0) or 0)
                for i in range(1, int(header.get("ZNAXIS", naxis) or 0) + 1)
            ]
            zbitpix = header.get("ZBITPIX")
            bitpix = int(zbitpix) if zbitpix is not None else None

        extname = header.get("EXTNAME")
        name = "PRIMARY" if index == 0 else str(extname).strip() if extname else ""

        wcs: WCS | None = None
        if kind == "IMAGE" and naxis >= 2:
            try:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore")
                    candidate = WCS(header)
                if candidate.has_celestial:
                    wcs = candidate
            except Exception:
                wcs = None

        metas.append(
            {
                "index": index,
                "name": name,
                "kind": kind,
                "bitpix": bitpix,
                "axes": axes,
                "naxis": naxis,
                "wcs": wcs,
            }
        )
    return metas


def summarize_image(arr: np.ndarray) -> dict[str, Any]:
    finite = np.isfinite(arr)
    finite_count = int(finite.sum())
    if finite_count == 0:
        minimum = maximum = None
    else:
        minimum = float(np.min(arr[finite]))
        maximum = float(np.max(arr[finite]))
    return {"min": minimum, "max": maximum, "finiteCount": finite_count}


def process_image(hdu: fits.hdu.base.ExtensionHDU | fits.PrimaryHDU, meta: dict[str, Any]) -> dict[str, Any]:
    if hdu.data is None:
        return {}
    arr = np.asarray(hdu.data)
    result: dict[str, Any] = {}

    if arr.ndim == 2:
        height, width = int(arr.shape[0]), int(arr.shape[1])
        result.update(summarize_image(arr))
        result["pixels"] = [
            {"x": x, "y": y, "value": to_json_value(arr[y, x])}
            for x, y in pixel_spots(width, height)
        ]
        wcs: WCS | None = meta["wcs"]
        if wcs is not None and wcs.has_celestial and wcs.pixel_n_dim == 2:
            points = []
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                for x, y in wcs_spots(width, height):
                    coord = wcs.pixel_to_world(float(x), float(y))
                    spherical = coord.spherical
                    points.append(
                        {
                            "x": x,
                            "y": y,
                            "raDeg": float(spherical.lon.degree),
                            "decDeg": float(spherical.lat.degree),
                        }
                    )
            result["wcs"] = {"points": points}
    elif arr.ndim == 1:
        samples = []
        for idx in sorted({0, len(arr) // 2, len(arr) - 1}):
            samples.append({"index": idx, "value": to_json_value(arr[idx])})
        finite_count = int(np.isfinite(arr).sum())
        spectrum: dict[str, Any] = {
            "length": int(arr.shape[0]),
            "finiteCount": finite_count,
            "samples": samples,
        }
        header = hdu.header
        crval = header.get("CRVAL1")
        cdelt = header.get("CDELT1")
        if crval is not None and cdelt is not None:
            crpix = header.get("CRPIX1", 1)
            linear = {
                "crpix1": float(crpix),
                "crval1": float(crval),
                "cdelt1": float(cdelt),
                "ctype1": str(header.get("CTYPE1", "") or "").strip(),
                "cunit1": str(header.get("CUNIT1", "") or "").strip(),
                "axis": [
                    {
                        "index": s["index"],
                        "value": float(crval) + (s["index"] + 1 - float(crpix)) * float(cdelt),
                    }
                    for s in samples
                ],
            }
            spectrum["linearWcs"] = linear
        result["spectrum"] = spectrum
    elif arr.ndim == 3:
        depth, height, width = int(arr.shape[0]), int(arr.shape[1]), int(arr.shape[2])
        x, y = width // 2, height // 2
        result["cube"] = {
            "shape": [width, height, depth],
            "slices": [
                {"slice": z, "x": x, "y": y, "value": to_json_value(arr[z, y, x])}
                for z in range(depth)
            ],
        }
    return result


def process_table(hdu: Any) -> dict[str, Any]:
    data = hdu.data
    row_count = 0 if data is None else len(data)
    columns: list[dict[str, Any]] = []
    for i, col in enumerate(hdu.columns):
        unit = str(col.unit).strip() if col.unit is not None else ""
        columns.append(
            {
                "index": i,
                "name": str(col.name or ""),
                "unit": unit,
                "format": str(col.format or ""),
            }
        )
    result: dict[str, Any] = {
        "rowCount": row_count,
        "columns": columns,
        "rows": [],
    }
    if data is None or row_count == 0:
        result["rows"] = []
        result["numericColumns"] = []
        return result

    fields = [data.field(i) for i in range(len(columns))]
    spot_rows = sorted({0, row_count // 2, row_count - 1})
    result["rows"] = [
        {"row": row, "values": [to_json_value(field[row]) for field in fields]}
        for row in spot_rows
    ]

    numeric_columns = []
    for i, field in enumerate(fields):
        raw = np.asarray(field)
        if raw.ndim != 1:
            continue
        if not np.issubdtype(raw.dtype, np.number):
            continue
        if np.issubdtype(raw.dtype, np.complexfloating):
            continue
        finite = np.isfinite(raw)
        finite_count = int(finite.sum())
        null_count = row_count - finite_count
        if finite_count > 0:
            minimum = float(np.min(raw[finite]))
            maximum = float(np.max(raw[finite]))
        else:
            minimum = maximum = None
        numeric_columns.append(
            {
                "index": i,
                "name": columns[i]["name"],
                "finiteCount": finite_count,
                "nullCount": null_count,
                "min": minimum,
                "max": maximum,
                "samples": [
                    {"row": row, "value": to_json_value(raw[row])}
                    for row in sorted({0, row_count // 2, row_count - 1})
                ],
            }
        )
    result["numericColumns"] = numeric_columns
    return result


def process_file(path: Path) -> dict[str, Any]:
    with fits.open(path, ignore_blank=False) as hdul:
        metas = snapshot_metadata(hdul)
        hdus: list[dict[str, Any]] = []
        for hdu, meta in zip(hdul, metas):
            entry: dict[str, Any] = {
                "index": meta["index"],
                "name": meta["name"],
                "kind": meta["kind"],
                "bitpix": meta["bitpix"],
                "axes": meta["axes"],
            }
            try:
                if meta["kind"] == "IMAGE":
                    entry.update(process_image(hdu, meta))
                elif meta["kind"] in ("BINTABLE", "TABLE"):
                    entry["table"] = process_table(hdu)
            except Exception as exc:  # keep metadata even for odd fixtures
                entry["error"] = f"{type(exc).__name__}: {exc}"
            hdus.append(entry)
    return {"path": rel_path(path), "hdus": hdus}


def ecsv_datatype(dtype: Any) -> str:
    kind = dtype.kind
    if kind == "b":
        return "bool"
    if kind in ("U", "S"):
        return "string"
    if kind == "i":
        return f"int{dtype.itemsize * 8}"
    if kind == "u":
        return f"uint{dtype.itemsize * 8}"
    if kind == "f":
        return f"float{dtype.itemsize * 8}"
    return str(dtype.name)


def meta_scalar_text(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, (bool, np.bool_)):
        return "true" if value else "false"
    if isinstance(value, (int, np.integer)):
        return str(int(value))
    if isinstance(value, (float, np.floating)):
        number = float(value)
        return str(int(number)) if number.is_integer() else str(number)
    return str(value)


def flatten_meta(value: Any, prefix: str, out: list[dict[str, str]]) -> None:
    if isinstance(value, Mapping):
        entries = list(value.items())
        if not entries:
            if prefix:
                out.append({"key": prefix, "value": "{}"})
            return
        for key, item in entries:
            flatten_meta(item, str(key) if not prefix else f"{prefix}.{key}", out)
        return
    if isinstance(value, (list, tuple, np.ndarray)):
        items = list(value)
        if not items:
            if prefix:
                out.append({"key": prefix, "value": "[]"})
            return
        for index, item in enumerate(items):
            flatten_meta(item, f"{prefix}[{index}]", out)
        return
    if prefix:
        out.append({"key": prefix, "value": meta_scalar_text(value)})


def to_ecsv_json(value: Any, force_string: bool = False) -> Any:
    """JSON-safe ECSV cell; int64 columns with any unsafe value stringify all cells."""
    if value is None or np.ma.is_masked(value):
        return None
    if isinstance(value, (np.bool_, bool)):
        return bool(value)
    if isinstance(value, (np.integer, int)):
        integer = int(value)
        if force_string or abs(integer) > MAX_SAFE_INTEGER:
            return str(integer)
        return integer
    if isinstance(value, (np.floating, float)):
        number = float(value)
        return number if math.isfinite(number) else None
    if isinstance(value, (bytes, np.bytes_)):
        return bytes(value).decode("utf-8", "replace")
    if isinstance(value, (str, np.str_)):
        return str(value)
    if isinstance(value, np.ndarray):
        return [to_ecsv_json(item) for item in value]
    return str(value)


def is_nonfinite_float(value: Any) -> bool:
    return isinstance(value, (float, np.floating)) and not math.isfinite(float(value))


def process_ecsv(path: Path) -> dict[str, Any]:
    table = Table.read(str(path), format="ascii.ecsv")
    row_count = len(table)
    names = [str(name) for name in table.colnames]
    columns: list[dict[str, Any]] = []
    base_datatypes: list[str] = []
    unsafe_columns: list[bool] = []

    for index, name in enumerate(names):
        col = table[name]
        base = ecsv_datatype(col.dtype)
        is_array = col.ndim > 1
        datatype = "string" if is_array else base
        subtype = None
        if is_array:
            dims = "".join(f"[{int(size)}]" for size in col.shape[1:])
            subtype = f"{base}{dims}"
        unsafe = False
        if base in ("int64", "uint64") and not is_array:
            for row in range(row_count):
                raw = col[row]
                if not np.ma.is_masked(raw) and isinstance(raw, (np.integer, int)):
                    if abs(int(raw)) > MAX_SAFE_INTEGER:
                        unsafe = True
                        break
        unit = str(col.unit).strip() if col.unit is not None else ""
        description = str(col.description) if col.description is not None else ""
        columns.append(
            {
                "index": index,
                "name": name,
                "datatype": datatype,
                "subtype": subtype,
                "unit": unit,
                "description": description,
                "unsafeInt64": unsafe,
            }
        )
        base_datatypes.append(base)
        unsafe_columns.append(unsafe)

    rows: list[dict[str, Any]] = []
    masked_positions: list[dict[str, Any]] = []
    nan_positions: list[dict[str, Any]] = []
    for row in range(row_count):
        values: list[Any] = []
        for index, name in enumerate(names):
            raw = table[name][row]
            if np.ma.is_masked(raw):
                masked_positions.append({"row": row, "column": index, "name": name})
            elif np.ndim(raw) == 0 and is_nonfinite_float(raw):
                nan_positions.append({"row": row, "column": index, "name": name})
            values.append(to_ecsv_json(raw, force_string=unsafe_columns[index]))
        rows.append({"row": row, "values": values})

    numeric_columns: list[dict[str, Any]] = []
    for index, name in enumerate(names):
        col = table[name]
        if col.ndim > 1 or col.dtype.kind not in ("i", "u", "f"):
            continue
        unsafe = unsafe_columns[index]
        values: list[Any] = []
        finite_values: list[int | float] = []
        for row in range(row_count):
            raw = col[row]
            if np.ma.is_masked(raw):
                values.append(None)
            elif is_nonfinite_float(raw):
                values.append(None)
            else:
                values.append(to_ecsv_json(raw, force_string=unsafe))
                finite_values.append(
                    int(raw) if isinstance(raw, (np.integer, int)) else float(raw)
                )
        finite_count = len(finite_values)
        if finite_count > 0:
            minimum = to_ecsv_json(min(finite_values), force_string=unsafe)
            maximum = to_ecsv_json(max(finite_values), force_string=unsafe)
        else:
            minimum = maximum = None
        numeric_columns.append(
            {
                "index": index,
                "name": name,
                "finiteCount": finite_count,
                "nullCount": row_count - finite_count,
                "min": minimum,
                "max": maximum,
                "values": values,
            }
        )

    meta: list[dict[str, str]] = []
    flatten_meta(table.meta, "", meta)
    return {
        "path": rel_path(path),
        "rowCount": row_count,
        "columnCount": len(names),
        "columns": columns,
        "meta": meta,
        "maskedPositions": masked_positions,
        "nanPositions": nan_positions,
        "rows": rows,
        "numericColumns": numeric_columns,
    }


def write_golden(out_path: Path, output: dict[str, Any]) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(output, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extra", nargs="*", help="Additional FITS or .ecsv files to include")
    parser.add_argument("--out", default=None, help="FITS golden output JSON path")
    parser.add_argument(
        "--ecsv-out", default=None, help="ECSV golden output JSON path"
    )
    args = parser.parse_args()

    extra_paths = [Path(p) for p in args.extra]
    extra_fits = [p for p in extra_paths if p.suffix.lower() != ".ecsv"]
    extra_ecsv = [p for p in extra_paths if p.suffix.lower() == ".ecsv"]
    explicit_fits_only = (
        args.ecsv_out is None
        and not extra_ecsv
        and (args.out is not None or bool(args.extra))
    )

    inputs = [p for p in DEFAULT_INPUTS if p.exists()]
    inputs.extend(extra_fits)
    if not inputs:
        raise SystemExit("No FITS inputs found")

    fits_out = Path(args.out) if args.out is not None else DEFAULT_OUT
    files = [process_file(path) for path in inputs]
    write_golden(fits_out, {"schemaVersion": 1, "files": files})
    with_hdus = sum(len(f["hdus"]) for f in files)
    print(f"Wrote {fits_out} ({len(files)} files, {with_hdus} HDUs)")

    if explicit_fits_only:
        return

    ecsv_inputs = default_ecsv_inputs()
    ecsv_inputs.extend(extra_ecsv)
    if not ecsv_inputs:
        raise SystemExit("No ECSV inputs found")
    ecsv_out = Path(args.ecsv_out) if args.ecsv_out is not None else DEFAULT_ECSV_OUT
    ecsv_files = [process_ecsv(path) for path in ecsv_inputs]
    write_golden(ecsv_out, {"schemaVersion": 1, "files": ecsv_files})
    print(f"Wrote {ecsv_out} ({len(ecsv_files)} ECSV files)")


if __name__ == "__main__":
    main()
