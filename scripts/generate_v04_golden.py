#!/usr/bin/env python3
"""Generate v0.4 golden-reference JSON for GeoTIFF and HDF5/NetCDF parsers.

Reads committed v0.4 samples and fixtures and writes deterministic ground
truth from tifffile (with a Pillow fallback for LZW because imagecodecs is not
installed), h5py and scipy.io.netcdf_file to:
  tests/fixtures/geotiff/tifffile-geotiff-golden.json
  tests/fixtures/hdf5/h5py-netcdf-golden.json

Usage:
    python scripts/generate_v04_golden.py
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import h5py
import numpy as np
import tifffile
from PIL import Image
from scipy.io import netcdf_file

REPO_ROOT = Path(__file__).resolve().parent.parent
GEOTIFF_DIR = REPO_ROOT / "tests" / "fixtures" / "geotiff"
HDF5_DIR = REPO_ROOT / "tests" / "fixtures" / "hdf5"
GEOTIFF_OUT = GEOTIFF_DIR / "tifffile-geotiff-golden.json"
HDF5_OUT = HDF5_DIR / "h5py-netcdf-golden.json"

GEOTIFF_INPUTS = [
    REPO_ROOT / "public" / "samples" / "crater_dem.tif",
    GEOTIFF_DIR / "deflate_float32.tif",
    GEOTIFF_DIR / "dem_wgs84.tif",
    GEOTIFF_DIR / "lzw_rgb.tif",
    GEOTIFF_DIR / "multiband_utm_uint16.tif",
    GEOTIFF_DIR / "nodata_nan.tif",
    GEOTIFF_DIR / "plain_uint8.tif",
    GEOTIFF_DIR / "transformation_wgs84.tif",
]

HIERARCHY_INPUTS = [
    REPO_ROOT / "public" / "samples" / "solar_cube.h5",
    HDF5_DIR / "basic.h5",
    HDF5_DIR / "netcdf4.nc",
    HDF5_DIR / "classic.nc",
]

COMPRESSION_NAMES = {
    1: "Uncompressed",
    5: "LZW",
    6: "JPEG (old-style)",
    7: "JPEG",
    8: "Deflate",
    32946: "Deflate",
    32773: "PackBits",
    34887: "LERC",
    50000: "ZSTD",
    50001: "WebP",
}
MODEL_TYPES = {1: "projected", 2: "geographic", 3: "geocentric"}
NETCDF3_TYPES = {
    "b": "int8",
    "c": "char",
    "h": "int16",
    "i": "int32",
    "f": "float32",
    "d": "float64",
}
MISSING = object()


def rel_path(path: Path) -> str:
    return path.resolve().relative_to(REPO_ROOT).as_posix()


def write_golden(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


def encode_number(value: Any) -> Any:
    """Convert numpy numbers to JSON-safe values, encoding non-finite values."""
    if isinstance(value, np.generic):
        value = value.item()
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    number = float(value)
    if math.isnan(number):
        return "NaN"
    if math.isinf(number):
        return "Inf" if number > 0 else "-Inf"
    if number.is_integer() and abs(number) < 2**53:
        return int(number)
    return number


def encode_optional_number(value: Any) -> Any:
    return None if value is None else encode_number(value)


# ---------------------------------------------------------------------------
# GeoTIFF
# ---------------------------------------------------------------------------


def tag_value(page: tifffile.TiffPage, name: str, default: Any = None) -> Any:
    tag = page.tags.get(name)
    if tag is not None:
        return tag.value
    # tifffile exposes the GeoTIFF model tags through geotiff_tags rather than
    # page.tags for some files.
    geo_tag = (page.geotiff_tags or {}).get(name)
    return default if geo_tag is None else geo_tag


def first_number(value: Any, default: Any = None) -> Any:
    if isinstance(value, (int, float, np.number)):
        return value.item() if isinstance(value, np.generic) else value
    if isinstance(value, (tuple, list)) and value:
        return first_number(value[0], default)
    return default


def affine_from_tags(
    pixel_scale: Any, tiepoint: Any, transformation: Any, pixel_is_point: bool
) -> dict[str, float] | None:
    half = 0.0 if pixel_is_point else 0.5
    if transformation is not None:
        matrix = np.asarray(transformation, dtype=float).reshape(-1)
        if matrix.size >= 16:
            m = [float(item) for item in matrix]
            a, b, c0, d, e, f0 = m[0], m[1], m[3], m[4], m[5], m[7]
            if all(math.isfinite(item) for item in (a, b, c0, d, e, f0)):
                return {
                    "a": a,
                    "b": b,
                    "c": c0 + (a + b) * half,
                    "d": d,
                    "e": e,
                    "f": f0 + (d + e) * half,
                }
    if (
        tiepoint is not None
        and pixel_scale is not None
        and len(tiepoint) >= 6
        and len(pixel_scale) >= 2
    ):
        i, j = float(tiepoint[0]), float(tiepoint[1])
        x, y = float(tiepoint[3]), float(tiepoint[4])
        sx, sy = float(pixel_scale[0]), float(pixel_scale[1])
        if all(math.isfinite(item) for item in (i, j, x, y, sx, sy)) and sx and sy:
            return {
                "a": sx,
                "b": 0.0,
                "c": x + (half - i) * sx,
                "d": 0.0,
                "e": -sy,
                "f": y + (j - half) * sy,
            }
    return None


def scale_affine(
    affine: dict[str, float], scale_x: float, scale_y: float
) -> dict[str, float]:
    dx = (scale_x - 1.0) / 2.0
    dy = (scale_y - 1.0) / 2.0
    return {
        "a": affine["a"] * scale_x,
        "b": affine["b"] * scale_y,
        "c": affine["c"] + affine["a"] * dx + affine["b"] * dy,
        "d": affine["d"] * scale_x,
        "e": affine["e"] * scale_y,
        "f": affine["f"] + affine["d"] * dx + affine["e"] * dy,
    }


def pixel_to_geo(affine: dict[str, float], col: float, row: float) -> dict[str, float]:
    return {
        "x": affine["a"] * col + affine["b"] * row + affine["c"],
        "y": affine["d"] * col + affine["e"] * row + affine["f"],
    }


def geo_bounds(
    affine: dict[str, float], width: int, height: int
) -> list[float]:
    corners = [
        (-0.5, -0.5),
        (width - 0.5, -0.5),
        (width - 0.5, height - 0.5),
        (-0.5, height - 0.5),
    ]
    points = [pixel_to_geo(affine, col, row) for col, row in corners]
    xs = [point["x"] for point in points]
    ys = [point["y"] for point in points]
    return [min(xs), min(ys), max(xs), max(ys)]


def clean_text(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    text = str(value).replace("\x00", "").strip()
    return text or None


def geotiff_keys(page: tifffile.TiffPage) -> dict[str, Any]:
    tags = page.geotiff_tags or {}

    def as_int(name: str) -> int | None:
        value = tags.get(name)
        if value is None:
            return None
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

    def epsg_or_none(value: int | None) -> int | None:
        if value is None or value <= 0 or value == 32767:
            return None
        return value

    geographic = epsg_or_none(as_int("GeographicTypeGeoKey"))
    projected = epsg_or_none(as_int("ProjectedCSTypeGeoKey"))
    model_type = MODEL_TYPES.get(as_int("GTModelTypeGeoKey") or -1, "none")
    if model_type == "none":
        if projected is not None:
            model_type = "projected"
        elif geographic is not None:
            model_type = "geographic"
    citation = clean_text(tags.get("GTCitationGeoKey")) or clean_text(
        tags.get("GeogCitationGeoKey")
    )
    return {
        "modelType": model_type,
        "epsg": projected if projected is not None else geographic,
        "geographicEpsg": geographic,
        "projectedEpsg": projected,
        "citation": citation,
        "pixelIsPoint": as_int("GTRasterTypeGeoKey") == 2,
    }


def has_crs_info(keys: dict[str, Any]) -> bool:
    return (
        keys["modelType"] != "none"
        or keys["epsg"] is not None
        or keys["citation"] is not None
    )


def page_array(path: Path, page: tifffile.TiffPage, page_index: int) -> np.ndarray:
    compression = int(page.compression)
    if compression == 5:
        # tifffile needs the optional imagecodecs package for LZW; Pillow is an
        # independent TIFF decoder used only for the LZW fixture's pixels.
        with Image.open(path) as image:
            image.seek(page_index)
            return np.asarray(image)
    return page.asarray()


def band_array(array: np.ndarray, index: int, samples: int) -> np.ndarray:
    if array.ndim == 2:
        if index != 0 or samples != 1:
            raise RuntimeError(f"2-D raster cannot provide band {index}/{samples}")
        return array
    if array.ndim == 3:
        if array.shape[-1] == samples:
            return array[:, :, index]
        if array.shape[0] == samples:
            return array[index, :, :]
    raise RuntimeError(f"unsupported raster shape {array.shape} for {samples} bands")


def band_golden(array: np.ndarray, no_data: float | None) -> dict[str, Any]:
    rounded_no_data = (
        float(np.float32(no_data))
        if no_data is not None and math.isfinite(no_data)
        else None
    )
    values: list[Any] = []
    masked_positions: list[int] = []
    finite: list[Any] = []
    for index, raw in enumerate(array.reshape(-1)):
        value = raw.item() if isinstance(raw, np.generic) else raw
        number = float(value)
        is_sentinel = no_data is not None and (
            number == no_data
            or (rounded_no_data is not None and number == rounded_no_data)
        )
        if not math.isfinite(number) or is_sentinel:
            masked_positions.append(index)
            values.append("NaN")
        else:
            encoded = encode_number(value)
            values.append(encoded)
            finite.append(encoded)
    return {
        "values": values,
        "maskedPositions": masked_positions,
        "finiteCount": len(finite),
        "min": min(finite) if finite else None,
        "max": max(finite) if finite else None,
    }


def process_geotiff(path: Path) -> dict[str, Any]:
    with tifffile.TiffFile(path) as tiff:
        pages = list(tiff.pages)
        decoded_arrays: dict[int, np.ndarray] = {}
        ifds: list[dict[str, Any]] = []
        reference: dict[str, Any] | None = None
        for index, page in enumerate(pages):
            width = int(page.imagewidth)
            height = int(page.imagelength)
            samples = int(page.samplesperpixel)
            compression = int(page.compression)
            new_subfile = first_number(tag_value(page, "NewSubfileType", 0), 0)
            is_overview = bool(int(new_subfile) & 1)
            keys = geotiff_keys(page)
            transform = affine_from_tags(
                tag_value(page, "ModelPixelScale"),
                tag_value(page, "ModelTiepoint"),
                tag_value(page, "ModelTransformation"),
                keys["pixelIsPoint"],
            )
            inherited = False
            if index > 0 and reference is not None:
                if transform is None:
                    transform = scale_affine(
                        reference["transform"],
                        reference["width"] / width,
                        reference["height"] / height,
                    )
                    inherited = True
                if not has_crs_info(keys):
                    keys = {
                        **reference["keys"],
                        "pixelIsPoint": keys["pixelIsPoint"],
                    }
                    inherited = True
            no_data_text = clean_text(tag_value(page, "GDAL_NODATA"))
            no_data: float | None = None
            if no_data_text is not None:
                try:
                    no_data = float(no_data_text)
                except ValueError:
                    no_data = None
            encoded_no_data = (
                None if no_data is None else encode_number(no_data)
            )

            array = page_array(path, page, index)
            decoded_arrays[index] = array
            bands = []
            for band_index in range(samples):
                band = band_array(array, band_index, samples)
                if tuple(band.shape) != (height, width):
                    raise RuntimeError(
                        f"{path}: band {band_index} shape {band.shape} "
                        f"does not match {(height, width)}"
                    )
                bands.append({"index": band_index, **band_golden(band, no_data)})

            points = []
            if transform is not None:
                for label, col, row in (
                    ("top-left", 0.0, 0.0),
                    ("center", (width - 1) / 2.0, (height - 1) / 2.0),
                    ("bottom-right", float(width - 1), float(height - 1)),
                ):
                    points.append(
                        {"label": label, "col": col, "row": row, **pixel_to_geo(transform, col, row)}
                    )

            ifds.append(
                {
                    "index": index,
                    "width": width,
                    "height": height,
                    "samplesPerPixel": samples,
                    "dtype": np.dtype(page.dtype).name,
                    "compressionCode": compression,
                    "compression": COMPRESSION_NAMES.get(
                        compression, f"Unknown (code {compression})"
                    ),
                    "isOverview": is_overview,
                    "georeferenceInherited": inherited,
                    "gdalNoData": encoded_no_data,
                    "gdalNoDataText": no_data_text,
                    "modelType": keys["modelType"],
                    "epsg": keys["epsg"],
                    "geographicEpsg": keys["geographicEpsg"],
                    "projectedEpsg": keys["projectedEpsg"],
                    "citation": keys["citation"],
                    "pixelIsPoint": keys["pixelIsPoint"],
                    "transform": transform,
                    "bounds": geo_bounds(transform, width, height)
                    if transform is not None
                    else None,
                    "referencePoints": points,
                    "bands": bands,
                }
            )
            if index == 0 and transform is not None:
                reference = {
                    "transform": transform,
                    "keys": keys,
                    "width": width,
                    "height": height,
                }
    return {
        "path": rel_path(path),
        "ifdCount": len(ifds),
        "ifds": ifds,
    }


# ---------------------------------------------------------------------------
# HDF5 / NetCDF
# ---------------------------------------------------------------------------


def clip_text(text: str, limit: int = 140) -> str:
    return text if len(text) <= limit else f"{text[: limit - 3]}..."


def js_number_text(value: float) -> str:
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Inf" if value > 0 else "-Inf"
    if value == 0:
        return "0"
    if value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    text = repr(float(value))
    if "e" in text:
        mantissa, exponent = text.lower().split("e")
        sign = ""
        if exponent.startswith(("+", "-")):
            sign, exponent = exponent[0], exponent[1:]
        exponent = exponent.lstrip("0") or "0"
        return f"{mantissa}e{sign}{exponent}"
    return text


def attr_text(value: Any, depth: int = 0) -> str:
    if value is None:
        return "unsupported attribute type"
    if isinstance(value, bytes):
        value = value.decode("utf-8", "replace")
    if isinstance(value, str):
        return clip_text(value.replace("\x00", "").rstrip("\x00"))
    if isinstance(value, (bool, np.bool_)):
        return "true" if bool(value) else "false"
    if isinstance(value, (int, float, np.integer, np.floating)):
        number = value.item() if isinstance(value, np.generic) else value
        return str(number) if isinstance(number, int) else js_number_text(number)
    if isinstance(value, np.ndarray):
        if value.ndim == 0:
            return attr_text(value.item(), depth)
        value = value.tolist()
    if isinstance(value, (list, tuple)):
        items = list(value)
        if depth >= 3:
            return f"[{len(items)} values]"
        shown = [attr_text(item, depth + 1) for item in items[:8]]
        suffix = ", ..." if len(items) > 8 else ""
        return f"[{', '.join(shown)}{suffix}]"
    return clip_text(str(value))


def is_reference_value(value: Any) -> bool:
    if isinstance(value, h5py.Reference):
        return True
    if isinstance(value, np.ndarray):
        if value.dtype == h5py.ref_dtype:
            return True
        if value.dtype.kind == "O":
            return any(is_reference_value(item) for item in value.flat)
        if value.dtype.fields:
            return any(
                is_reference_value(value[name]) for name in value.dtype.names or ()
            )
        return False
    if isinstance(value, (list, tuple)):
        return any(is_reference_value(item) for item in value)
    return False


def hdf5_attributes(owner: Any) -> list[dict[str, Any]]:
    attributes = []
    for name in sorted(owner.attrs.keys()):
        try:
            value = owner.attrs[name]
        except Exception:
            attributes.append({"name": name, "reference": True})
            continue
        if is_reference_value(value):
            attributes.append({"name": name, "reference": True})
        else:
            attributes.append({"name": name, "value": attr_text(value)})
    return attributes


def raw_attribute(owner: Any, name: str) -> Any:
    try:
        return owner.attrs[name] if name in owner.attrs else MISSING
    except Exception:
        return MISSING


def numeric_fill_value(owner: Any) -> Any:
    for name in ("_FillValue", "missing_value"):
        value = raw_attribute(owner, name)
        if value is MISSING:
            continue
        number = first_numeric(value)
        if number is not None:
            return number
    return None


def first_numeric(value: Any) -> Any:
    if isinstance(value, np.ndarray):
        if value.size == 0:
            return None
        value = value.reshape(-1)[0]
    if isinstance(value, (list, tuple)):
        for item in value:
            found = first_numeric(item)
            if found is not None:
                return found
        return None
    if isinstance(value, (int, float, np.integer, np.floating)) and not isinstance(
        value, (bool, np.bool_)
    ):
        number = value.item() if isinstance(value, np.generic) else value
        if isinstance(number, float) and not math.isfinite(number):
            return None
        return number
    return None


def hdf5_dtype(dataset: h5py.Dataset) -> tuple[str, str, bool]:
    """Return (dtype label, kind, is_compound)."""
    dtype = dataset.dtype
    if dtype.names is not None:
        return "compound", "unsupported", True
    string_info = h5py.check_string_dtype(dtype)
    if string_info is not None:
        length = string_info.length
        if length is None:
            return "string (variable length)", "string", False
        return f"string[{length}]", "string", False
    if dtype.kind in ("i", "u", "f"):
        prefix = "float" if dtype.kind == "f" else "int" if dtype.kind == "i" else "uint"
        return f"{prefix}{dtype.itemsize * 8}", "numeric", False
    return "unsupported", "unsupported", False


def decode_hdf5_string(value: Any) -> str:
    if isinstance(value, (bytes, np.bytes_)):
        return bytes(value).decode("utf-8", "replace").rstrip("\x00")
    return str(value).rstrip("\x00")


def numeric_dataset_values(
    array: np.ndarray, fill_value: Any
) -> dict[str, Any]:
    flat = np.asarray(array).reshape(-1)
    values: list[Any] = []
    nan_positions: list[int] = []
    fill_positions: list[int] = []
    finite: list[Any] = []
    sentinel = fill_value if isinstance(fill_value, (int, float)) else None
    for index, raw in enumerate(flat):
        value = raw.item() if isinstance(raw, np.generic) else raw
        if isinstance(value, float) and math.isnan(value):
            nan_positions.append(index)
            values.append("NaN")
            continue
        encoded = encode_number(value)
        values.append(encoded)
        is_fill = sentinel is not None and value == sentinel
        if is_fill:
            fill_positions.append(index)
        elif not (isinstance(value, float) and math.isinf(value)):
            finite.append(encoded)
    return {
        "values": values,
        "nanPositions": nan_positions,
        "fillPositions": fill_positions,
        "finiteCount": len(finite),
        "min": min(finite) if finite else None,
        "max": max(finite) if finite else None,
    }


def dataset_golden_hdf5(dataset: h5py.Dataset) -> dict[str, Any]:
    dtype_label, kind, compound = hdf5_dtype(dataset)
    attributes = hdf5_attributes(dataset)
    fill_value = numeric_fill_value(dataset)
    encoded_fill = encode_optional_number(fill_value)
    result: dict[str, Any] = {
        "path": dataset.name,
        "shape": list(dataset.shape),
        "dtype": dtype_label,
        "kind": kind,
        "attributes": attributes,
        "fillValue": encoded_fill,
    }
    if compound:
        result["unsupportedCompound"] = True
        result["values"] = None
        return result

    attr_names = {item["name"]: item for item in attributes}
    name_attr = attr_names.get("NAME")
    class_attr = attr_names.get("CLASS")
    dimension_only = bool(
        class_attr
        and not class_attr.get("reference")
        and "DIMENSION_SCALE" in str(class_attr.get("value", ""))
        and name_attr
        and not name_attr.get("reference")
        and str(name_attr.get("value", "")).startswith(
            "This is a netCDF dimension but not a netCDF variable."
        )
    )
    if dimension_only:
        result["dimensionOnly"] = True
        result["values"] = None
        return result

    raw = dataset[()]
    array = np.asarray(raw)
    if kind == "string":
        flat = array.reshape(-1)
        result["values"] = [decode_hdf5_string(item) for item in flat]
        return result
    if kind == "numeric":
        result.update(numeric_dataset_values(array, fill_value))
        return result
    result["values"] = None
    return result


def process_hdf5(path: Path) -> dict[str, Any]:
    with h5py.File(path, "r") as handle:
        groups: list[dict[str, Any]] = []
        datasets: list[dict[str, Any]] = []
        has_dimension_scale = False

        def visit(name: str, obj: Any) -> None:
            nonlocal has_dimension_scale
            if isinstance(obj, h5py.Group):
                groups.append(
                    {"path": f"/{name}", "attributes": hdf5_attributes(obj)}
                )
                return
            if isinstance(obj, h5py.Dataset):
                datasets.append(dataset_golden_hdf5(obj))
                class_attr = raw_attribute(obj, "CLASS")
                if class_attr is not MISSING and b"DIMENSION_SCALE" in (
                    class_attr if isinstance(class_attr, bytes) else str(class_attr).encode()
                ):
                    has_dimension_scale = True

        handle.visititems(visit)
        root_attrs = hdf5_attributes(handle)
        nc_properties = raw_attribute(handle, "_NCProperties") is not MISSING
        fmt = "NetCDF-4" if nc_properties or has_dimension_scale else "HDF5"
        summary: dict[str, Any] = {
            "path": rel_path(path),
            "format": fmt,
            "routeFormat": "HDF5",
            "groupCount": len(groups),
            "datasetCount": len(datasets),
            "rootAttributes": root_attrs,
            "groups": sorted(groups, key=lambda item: item["path"]),
            "datasets": sorted(datasets, key=lambda item: item["path"]),
        }
        return summary


def scipy_attr_text(value: Any) -> str:
    if isinstance(value, np.ndarray) and value.ndim == 0:
        value = value.item()
    if isinstance(value, np.ndarray):
        value = value.tolist()
    return attr_text(value)


def scipy_attributes(attributes: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {"name": name, "value": scipy_attr_text(attributes[name])}
        for name in sorted(attributes.keys())
    ]


def process_netcdf3(path: Path) -> dict[str, Any]:
    with netcdf_file(path, "r", mmap=False) as handle:
        variables = handle.variables
        dimensions: list[dict[str, Any]] = []
        for name, size in handle.dimensions.items():
            if size is None:
                for variable in variables.values():
                    if variable.dimensions and variable.dimensions[0] == name:
                        size = int(variable.shape[0])
                        break
            dimensions.append({"name": name, "size": int(size or 0)})

        datasets: list[dict[str, Any]] = []
        for name, variable in variables.items():
            typecode = variable.typecode()
            data = np.asarray(variable.data)
            if typecode == "c":
                dtype_label, kind = "char", "string"
            else:
                dtype_label = NETCDF3_TYPES.get(typecode, "unsupported")
                kind = "numeric" if dtype_label != "unsupported" else "unsupported"
            fill_value = None
            for attr_name in ("_FillValue", "missing_value"):
                if attr_name in variable._attributes:
                    found = first_numeric(variable._attributes[attr_name])
                    if found is not None:
                        fill_value = found
                        break
            gold: dict[str, Any] = {
                "path": f"/{name}",
                "shape": [int(size) for size in variable.shape],
                "dtype": dtype_label,
                "kind": kind,
                "attributes": scipy_attributes(variable._attributes),
                "fillValue": encode_optional_number(fill_value),
            }
            if kind == "string":
                if typecode == "c":
                    text = data.tobytes().decode("utf-8", "replace").rstrip("\x00")
                    gold["values"] = list(text)
                else:
                    gold["values"] = [
                        decode_hdf5_string(item) for item in data.reshape(-1)
                    ]
            elif kind == "numeric":
                gold.update(numeric_dataset_values(data, fill_value))
            else:
                gold["values"] = None
            datasets.append(gold)

        return {
            "path": rel_path(path),
            "format": "NetCDF-3",
            "routeFormat": "NETCDF3",
            "groupCount": 0,
            "datasetCount": len(datasets),
            "dimensions": dimensions,
            "rootAttributes": scipy_attributes(handle._attributes),
            "groups": [],
            "datasets": sorted(datasets, key=lambda item: item["path"]),
        }


def process_hierarchy(path: Path) -> dict[str, Any]:
    with path.open("rb") as stream:
        signature = stream.read(8)
    if signature.startswith(b"CDF"):
        return process_netcdf3(path)
    return process_hdf5(path)


def main() -> None:
    for path in GEOTIFF_INPUTS + HIERARCHY_INPUTS:
        if not path.exists():
            raise SystemExit(f"Missing golden input: {path}")

    geotiff_files = [process_geotiff(path) for path in GEOTIFF_INPUTS]
    write_golden(
        GEOTIFF_OUT,
        {"schemaVersion": 1, "files": geotiff_files},
    )
    print(
        f"Wrote {GEOTIFF_OUT} ({len(geotiff_files)} files, "
        f"{sum(entry['ifdCount'] for entry in geotiff_files)} IFDs) "
        f"[tifffile {tifffile.__version__}, Pillow LZW fallback]"
    )

    hierarchy_files = [process_hierarchy(path) for path in HIERARCHY_INPUTS]
    write_golden(
        HDF5_OUT,
        {"schemaVersion": 1, "files": hierarchy_files},
    )
    print(
        f"Wrote {HDF5_OUT} ({len(hierarchy_files)} files, "
        f"{sum(entry['datasetCount'] for entry in hierarchy_files)} datasets) "
        f"[h5py {h5py.__version__}]"
    )


if __name__ == "__main__":
    main()
