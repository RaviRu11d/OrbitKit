#!/usr/bin/env python3
"""Generate v0.3 golden-reference JSON for VOTable and Parquet parsers.

Reads committed VOTable and Parquet samples/fixtures and writes deterministic
ground truth from astropy.io.votable and pyarrow.parquet to:
  tests/fixtures/votable/astropy-votable-golden.json
  tests/fixtures/parquet/pyarrow-parquet-golden.json

Usage:
    python scripts/generate_v03_golden.py
"""

from __future__ import annotations

import base64
import datetime as dt
import json
import math
import struct
import warnings
from decimal import Decimal
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from astropy.io import votable

REPO_ROOT = Path(__file__).resolve().parent.parent
VOTABLE_FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "votable"
PARQUET_FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "parquet"
VOTABLE_OUT = VOTABLE_FIXTURE_DIR / "astropy-votable-golden.json"
PARQUET_OUT = PARQUET_FIXTURE_DIR / "pyarrow-parquet-golden.json"
MAX_SAFE_INTEGER = 2**53 - 1

VOTABLE_INPUTS = [
    REPO_ROOT / "public" / "samples" / "vizier_clusters.vot",
    VOTABLE_FIXTURE_DIR / "tabledata_resources.vot",
    VOTABLE_FIXTURE_DIR / "binary_astropy.vot",
    VOTABLE_FIXTURE_DIR / "binary2_astropy.vot",
    VOTABLE_FIXTURE_DIR / "boolean_binary.vot",
    VOTABLE_FIXTURE_DIR / "empty.vot",
    VOTABLE_FIXTURE_DIR / "bom_namespaced.vot",
]
PARQUET_INPUTS = [
    REPO_ROOT / "public" / "samples" / "gaia_nearby.parquet",
    PARQUET_FIXTURE_DIR / "basic_snappy.parquet",
    PARQUET_FIXTURE_DIR / "gzip_nullable.parquet",
    PARQUET_FIXTURE_DIR / "zstd_nested.parquet",
    PARQUET_FIXTURE_DIR / "no_stats.parquet",
    PARQUET_FIXTURE_DIR / "empty.parquet",
]

VOTABLE_NUMERIC_TYPES = {"unsignedByte", "short", "int", "long", "float", "double"}


def rel_path(path: Path) -> str:
    try:
        return path.resolve().relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return path.resolve().as_posix()


def write_golden(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def xml_votable_descriptors(path: Path) -> list[dict[str, Any]]:
    """Collect table identity, explicit field IDs and encoding in XML order."""
    root = ET.parse(str(path)).getroot()
    descriptors: list[dict[str, Any]] = []
    for elem in root.iter():
        if local_name(elem.tag) != "TABLE":
            continue
        fields = []
        encoding = "NONE"
        stream_text = ""
        for child in elem:
            cname = local_name(child.tag)
            if cname == "FIELD":
                fields.append(
                    {
                        "id": child.attrib.get("ID") or child.attrib.get("id") or None,
                        "name": child.attrib.get("name") or None,
                        "datatype": child.attrib.get("datatype") or "char",
                        "arraysize": child.attrib.get("arraysize") or "",
                        "unit": (child.attrib.get("unit") or "").strip(),
                    }
                )
            elif cname == "DATA":
                for data_child in child:
                    candidate = local_name(data_child.tag)
                    if candidate in ("TABLEDATA", "BINARY", "BINARY2", "FITS"):
                        encoding = candidate
                        for stream in data_child.iter():
                            if local_name(stream.tag) == "STREAM":
                                stream_text = "".join(stream.itertext())
                                break
                        break
        descriptors.append(
            {
                "name": elem.attrib.get("name") or None,
                "id": elem.attrib.get("ID") or elem.attrib.get("id") or None,
                "encoding": encoding,
                "streamText": stream_text,
                "fields": fields,
            }
        )
    return descriptors


def parse_array_shape(datatype: str, arraysize: str) -> tuple[bool, int, bool]:
    """Return (variable, fixed_count, scalar) matching OrbitKit's parser."""
    text = (arraysize or "").strip()
    is_string = datatype in ("char", "unicodeChar")
    if text == "":
        return False, 1, not is_string
    if is_string:
        if text.endswith("*"):
            bound = text[:-1]
            return True, int(bound) if bound else 1, False
        return False, int(text), False
    if text.endswith("*"):
        bound = text[:-1]
        return True, int(bound) if bound else 1, False
    count = 1
    for dim in text.split("x"):
        count *= int(dim)
    return False, count, count == 1


BINARY_SCALAR_SIZES = {
    "boolean": 1,
    "unsignedByte": 1,
    "short": 2,
    "int": 4,
    "long": 8,
    "float": 4,
    "double": 8,
}


def binary2_row_masks(descriptor: dict[str, Any]) -> list[list[bool]] | None:
    """Read BINARY2 mask bits directly from the stream.

    Astropy 8.0.3 drops BINARY2 null flags for variable-length string columns
    (object-dtype columns), so the golden generator uses the actual stream mask
    for masked positions while still taking values/metadata from Astropy.
    """
    if descriptor["encoding"] != "BINARY2":
        return None
    text = descriptor.get("streamText") or ""
    data = base64.b64decode(text)
    fields = descriptor["fields"]
    if not fields:
        return [] if not data else None
    shapes = [parse_array_shape(field["datatype"], field["arraysize"]) for field in fields]
    mask_bytes = (len(fields) + 7) // 8
    rows: list[list[bool]] = []
    pos = 0

    def read_count(offset: int) -> tuple[int, int]:
        if offset + 4 > len(data):
            raise RuntimeError("truncated BINARY2 variable-length count in mask scan")
        value = struct.unpack_from(">i", data, offset)[0]
        if value < 0:
            raise RuntimeError("negative BINARY2 variable-length count in mask scan")
        return value, offset + 4

    while pos < len(data):
        if pos + mask_bytes > len(data):
            raise RuntimeError("truncated BINARY2 mask bytes")
        mask = data[pos:pos + mask_bytes]
        pos += mask_bytes
        bits = [
            bool(mask[index >> 3] & (1 << (7 - (index & 7))))
            for index in range(len(fields))
        ]
        for field, (variable, count, _scalar) in zip(fields, shapes):
            datatype = field["datatype"]
            if datatype in ("char", "unicodeChar"):
                if variable:
                    count, pos = read_count(pos)
                size = count if datatype == "char" else count * 2
            elif datatype == "bit":
                if variable:
                    count, pos = read_count(pos)
                size = (count + 7) // 8
            elif datatype in ("floatComplex", "doubleComplex"):
                if variable:
                    count, pos = read_count(pos)
                unit = 4 if datatype == "floatComplex" else 8
                size = count * 2 * unit
            elif datatype in BINARY_SCALAR_SIZES:
                if variable:
                    count, pos = read_count(pos)
                size = count * BINARY_SCALAR_SIZES[datatype]
            else:
                raise RuntimeError(f"unsupported BINARY2 datatype {datatype!r} in mask scan")
            pos += size
            if pos > len(data):
                raise RuntimeError("truncated BINARY2 payload in mask scan")
        rows.append(bits)
    if pos != len(data):
        raise RuntimeError("BINARY2 mask scan did not end on a row boundary")
    return rows


def js_number(value: float) -> str:
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Inf" if value > 0 else "-Inf"
    if value == 0:
        return "0"
    if value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    text = repr(float(value))
    if "e" in text or "E" in text:
        mantissa, exponent = text.lower().split("e")
        sign = ""
        if exponent.startswith(("+", "-")):
            sign, exponent = exponent[0], exponent[1:]
        exponent = exponent.lstrip("0") or "0"
        if sign == "+":
            sign = "+"
        return f"{mantissa}e{sign}{exponent}"
    return text


def format_votable_number(value: float, single: bool) -> str:
    number = float(value)
    if single and math.isfinite(number):
        number = float(f"{number:.7g}")
    return js_number(number)


def format_complex(value: complex, single: bool) -> str:
    real = format_votable_number(float(np.real(value)), single)
    imag = format_votable_number(float(np.imag(value)), single)
    return f"({real}, {imag})"


def astropy_table_fields(table: Any) -> list[Any]:
    return list(table.fields)


def match_astropy_tables(
    path: Path, parsed: Any, descriptors: list[dict[str, Any]]
) -> list[tuple[dict[str, Any], Any, Any]]:
    """Align XML-order descriptors with Astropy tables via unique identity."""
    astropy_tables = list(parsed.iter_tables())
    if len(astropy_tables) != len(descriptors):
        raise RuntimeError(
            f"{path}: XML has {len(descriptors)} TABLE elements but Astropy "
            f"yielded {len(astropy_tables)} tables"
        )
    # Force lazy BINARY/BINARY2 parsing before reading field metadata.
    astropy_entries = []
    for table in astropy_tables:
        data_table = table.to_table(use_names_over_ids=True)
        field_names = [str(field.name) for field in astropy_table_fields(table)]
        astropy_entries.append((table, data_table, field_names))

    used: set[int] = set()
    aligned: list[tuple[dict[str, Any], Any, Any]] = []
    for index, descriptor in enumerate(descriptors):
        xml_name = descriptor["name"]
        xml_id = descriptor["id"]
        xml_field_names = [field["name"] for field in descriptor["fields"]]
        candidates = []
        for candidate_index, (table, data_table, field_names) in enumerate(astropy_entries):
            if candidate_index in used:
                continue
            if xml_name is not None and table.name != xml_name:
                continue
            if xml_name is None and table.name is not None:
                continue
            if xml_id is not None and table.ID != xml_id:
                continue
            if field_names != xml_field_names:
                continue
            candidates.append((candidate_index, table, data_table))
        if len(candidates) != 1:
            details = [
                {
                    "name": astropy_entries[idx][0].name,
                    "id": astropy_entries[idx][0].ID,
                    "fields": astropy_entries[idx][2],
                }
                for idx in range(len(astropy_entries))
                if idx not in used
            ]
            raise RuntimeError(
                f"{path}: could not uniquely align XML TABLE {index} "
                f"(name={xml_name!r}, id={xml_id!r}, fields={xml_field_names!r}); "
                f"unused Astropy tables: {details}"
            )
        candidate_index, table, data_table = candidates[0]
        used.add(candidate_index)
        aligned.append((descriptor, table, data_table))
    return aligned


def is_masked_value(value: Any) -> bool:
    if value is None or value is np.ma.masked:
        return True
    if np.ma.is_masked(value):
        return True
    try:
        return bool(np.all(np.ma.getmaskarray(value)))
    except Exception:
        return False


def row_mask(value: Any) -> np.ndarray:
    return np.asarray(np.ma.getmaskarray(value), dtype=bool)


def convert_votable_cell(
    value: Any,
    field: dict[str, Any],
    *,
    single: bool,
    scalar: bool,
    variable: bool,
) -> tuple[Any, str | None]:
    """Return (golden value, null-kind) where null-kind is null/Infinity/-Infinity."""
    datatype = field["datatype"]
    if datatype in ("char", "unicodeChar"):
        if is_masked_value(value):
            return None, "null"
        if isinstance(value, (bytes, np.bytes_)):
            text = bytes(value).decode("utf-8", "replace")
        else:
            text = str(value)
        return text, None

    if datatype == "bit":
        if value is None or value is np.ma.masked:
            return None, "null"
        arr = np.asarray(value)
        mask = row_mask(value)
        if arr.ndim == 0 or scalar:
            if mask.size and bool(mask.reshape(-1)[0]):
                return None, "null"
            return ("1" if bool(arr) else "0"), None
        flat = arr.reshape(-1)
        flat_mask = mask.reshape(-1)
        if bool(np.all(flat_mask)):
            return None, "null"
        bits = []
        for item, masked in zip(flat, flat_mask):
            if masked:
                break
            bits.append("1" if bool(item) else "0")
        return "".join(bits), None

    if is_masked_value(value):
        return None, "null"
    mask = row_mask(value)

    if datatype in ("floatComplex", "doubleComplex"):
        complex_single = datatype == "floatComplex"
        if scalar or np.ndim(value) == 0:
            number = complex(value)
            if not (math.isfinite(number.real) and math.isfinite(number.imag)):
                text = format_complex(number, complex_single)
                return text, None
            return format_complex(number, complex_single), None
        flat = np.asarray(value).reshape(-1)
        flat_mask = mask.reshape(-1)
        pieces = []
        for item, masked in zip(flat, flat_mask):
            if masked:
                pieces.append("null")
            else:
                pieces.append(format_complex(complex(item), complex_single))
        return f"[{', '.join(pieces)}]", None

    if datatype == "boolean":
        if scalar or np.ndim(value) == 0:
            return bool(value), None
        flat = np.asarray(value).reshape(-1)
        flat_mask = mask.reshape(-1)
        pieces = [
            "null" if masked else ("true" if bool(item) else "false")
            for item, masked in zip(flat, flat_mask)
        ]
        return f"[{', '.join(pieces)}]", None

    if scalar or np.ndim(value) == 0:
        if datatype == "long":
            return int(value), None
        if datatype in ("float", "double"):
            number = float(value)
            if math.isnan(number):
                return None, "null"
            if math.isinf(number):
                return None, "Infinity" if number > 0 else "-Infinity"
            return number, None
        return int(value), None

    # Fixed or variable numeric arrays.
    flat = np.asarray(value).reshape(-1)
    flat_mask = mask.reshape(-1)
    pieces = []
    for item, masked in zip(flat, flat_mask):
        if masked:
            pieces.append("null")
        elif datatype == "long":
            pieces.append(str(int(item)))
        elif datatype in ("float", "double"):
            if math.isnan(float(item)):
                pieces.append("NaN")
            elif math.isinf(float(item)):
                pieces.append("Inf" if float(item) > 0 else "-Inf")
            else:
                pieces.append(format_votable_number(float(item), single))
        else:
            pieces.append(str(int(item)))
    return f"[{', '.join(pieces)}]", None


def process_votable(path: Path) -> dict[str, Any]:
    descriptors = xml_votable_descriptors(path)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        parsed = votable.parse(str(path), invalid="mask")
        aligned = match_astropy_tables(path, parsed, descriptors)
        tables: list[dict[str, Any]] = []
        for table_index, (descriptor, table, data_table) in enumerate(aligned):
            astropy_fields = astropy_table_fields(table)
            fields: list[dict[str, Any]] = []
            for field_index, astropy_field in enumerate(astropy_fields):
                xml_field = descriptor["fields"][field_index]
                fields.append(
                    {
                        "name": str(astropy_field.name or ""),
                        "id": xml_field["id"],
                        "datatype": str(astropy_field.datatype or ""),
                        "arraysize": str(astropy_field.arraysize or ""),
                        "unit": xml_field["unit"],
                        "ucd": str(astropy_field.ucd or ""),
                        "utype": str(astropy_field.utype or ""),
                        "xtype": str(getattr(astropy_field, "xtype", "") or ""),
                        "description": str(astropy_field.description or ""),
                    }
                )
            row_count = len(data_table)
            column_count = len(fields)

            shapes = [
                parse_array_shape(field["datatype"], field["arraysize"])
                for field in fields
            ]
            unsafe_long = [False] * column_count
            for col_index, field in enumerate(fields):
                if field["datatype"] != "long" or not shapes[col_index][2]:
                    continue
                column = data_table.columns[col_index]
                for row in range(row_count):
                    raw = column[row]
                    if is_masked_value(raw):
                        continue
                    if abs(int(raw)) > MAX_SAFE_INTEGER:
                        unsafe_long[col_index] = True
                        break

            binary2_masks = binary2_row_masks(descriptor)
            if binary2_masks is not None and len(binary2_masks) != row_count:
                raise RuntimeError(
                    f"{path}: table {table_index} has {row_count} Astropy rows but "
                    f"{len(binary2_masks)} BINARY2 mask rows"
                )

            masked_positions: list[dict[str, Any]] = []
            non_finite_positions: list[dict[str, Any]] = []
            rows: list[dict[str, Any]] = []
            cell_values: list[list[Any]] = []
            for row in range(row_count):
                values: list[Any] = []
                for col_index, field in enumerate(fields):
                    variable, _count, scalar = shapes[col_index]
                    raw = data_table.columns[col_index][row]
                    if binary2_masks is not None and binary2_masks[row][col_index]:
                        value, null_kind = None, "null"
                    else:
                        # Astropy masks NaN scalars; treating NaN as null matches OrbitKit.
                        value, null_kind = convert_votable_cell(
                            raw,
                            field,
                            single=field["datatype"] in ("float", "floatComplex"),
                            scalar=scalar,
                            variable=variable,
                        )
                    if null_kind == "null":
                        masked_positions.append(
                            {"row": row, "column": col_index, "name": field["name"]}
                        )
                        value = None
                    elif null_kind in ("Infinity", "-Infinity"):
                        non_finite_positions.append(
                            {
                                "row": row,
                                "column": col_index,
                                "name": field["name"],
                                "value": null_kind,
                            }
                        )
                        value = None
                    elif (
                        field["datatype"] == "long"
                        and scalar
                        and unsafe_long[col_index]
                        and value is not None
                    ):
                        value = str(value)
                    values.append(value)
                cell_values.append(values)
                rows.append({"row": row, "values": values})

            numeric_columns: list[dict[str, Any]] = []
            for col_index, field in enumerate(fields):
                variable, _count, scalar = shapes[col_index]
                if (
                    field["datatype"] not in VOTABLE_NUMERIC_TYPES
                    or not scalar
                    or variable
                ):
                    continue
                unsafe = unsafe_long[col_index]
                values: list[Any] = []
                finite_values: list[int | float] = []
                for row in range(row_count):
                    value = cell_values[row][col_index]
                    if value is None:
                        values.append(None)
                    elif unsafe:
                        values.append(str(value))
                        finite_values.append(int(value))
                    else:
                        values.append(value)
                        finite_values.append(value)
                finite_count = len(finite_values)
                if finite_count > 0:
                    minimum = min(finite_values)
                    maximum = max(finite_values)
                    if unsafe:
                        minimum, maximum = str(minimum), str(maximum)
                else:
                    minimum = maximum = None
                numeric_columns.append(
                    {
                        "index": col_index,
                        "name": field["name"],
                        "unsafeLong": unsafe,
                        "finiteCount": finite_count,
                        "nullCount": row_count - finite_count,
                        "min": minimum,
                        "max": maximum,
                        "values": values,
                    }
                )

            tables.append(
                {
                    "index": table_index,
                    "name": descriptor["name"],
                    "id": descriptor["id"],
                    "encoding": descriptor["encoding"],
                    "rowCount": row_count,
                    "columnCount": column_count,
                    "fields": fields,
                    "rows": rows,
                    "maskedPositions": masked_positions,
                    "nonFinitePositions": non_finite_positions,
                    "numericColumns": numeric_columns,
                }
            )
        return {
            "path": rel_path(path),
            "version": str(parsed.version or ""),
            "tableCount": len(tables),
            "tables": tables,
        }


# ---------------------------------------------------------------------------
# Parquet
# ---------------------------------------------------------------------------

def arrow_nested(type_: pa.DataType) -> bool:
    return (
        pa.types.is_list(type_)
        or pa.types.is_large_list(type_)
        or pa.types.is_fixed_size_list(type_)
        or pa.types.is_struct(type_)
        or pa.types.is_map(type_)
    )


def arrow_temporal(type_: pa.DataType) -> bool:
    return (
        pa.types.is_timestamp(type_)
        or pa.types.is_date(type_)
        or pa.types.is_time(type_)
    )


def normalize_logical(leaf: Any | None, field: pa.Field) -> str:
    type_ = field.type
    if arrow_nested(type_):
        if pa.types.is_map(type_):
            return "MAP"
        if pa.types.is_struct(type_):
            return ""
        return "LIST"
    if leaf is None:
        return ""
    raw = str(leaf.logical_type)
    if raw and raw != "None":
        if raw == "String":
            return "STRING"
        if raw == "Date":
            return "DATE"
        if raw.startswith("Timestamp("):
            unit = "MILLIS"
            for token, label in (
                ("timeUnit=milliseconds", "MILLIS"),
                ("timeUnit=microseconds", "MICROS"),
                ("timeUnit=nanoseconds", "NANOS"),
                ("timeUnit=seconds", "SECONDS"),
            ):
                if token in raw:
                    unit = label
                    break
            return f"TIMESTAMP({unit})"
        if raw.startswith("Time("):
            unit = "MILLIS"
            for token, label in (
                ("timeUnit=milliseconds", "MILLIS"),
                ("timeUnit=microseconds", "MICROS"),
                ("timeUnit=nanoseconds", "NANOS"),
                ("timeUnit=seconds", "SECONDS"),
            ):
                if token in raw:
                    unit = label
                    break
            return f"TIME({unit})"
        if raw.startswith("Int("):
            width = "64"
            for candidate in ("8", "16", "32", "64"):
                if f"bitWidth={candidate}" in raw:
                    width = candidate
            signed = "isSigned=true" in raw
            return f"INTEGER({width},{'signed' if signed else 'unsigned'})"
        if raw.startswith("Decimal("):
            precision = raw.split("precision=", 1)[1].split(",", 1)[0].split(")", 1)[0]
            scale = raw.split("scale=", 1)[1].split(",", 1)[0].split(")", 1)[0]
            return f"DECIMAL({precision},{scale})"
        if raw == "Float16":
            return "FLOAT16"
        return raw.upper()
    converted = str(leaf.converted_type)
    return "" if converted in ("", "NONE") else converted


def leaf_columns(pf: pq.ParquetFile) -> list[Any]:
    return [pf.schema.column(i) for i in range(len(pf.schema))]


def path_parts(path: Any) -> list[str]:
    if isinstance(path, str):
        return path.split(".")
    return [str(part) for part in path]


def column_compressions(metadata: Any, name: str) -> str:
    codecs: list[str] = []
    for group_index in range(metadata.num_row_groups):
        group = metadata.row_group(group_index)
        for col_index in range(group.num_columns):
            chunk = group.column(col_index)
            parts = path_parts(chunk.path_in_schema)
            if parts and parts[0] == name and chunk.compression not in codecs:
                codecs.append(chunk.compression)
    return ", ".join(codecs)


def parquet_unsafe_int64(
    metadata: Any, name: str, physical_type: str, logical_type: str
) -> bool:
    if physical_type != "INT64" or logical_type.startswith(("TIMESTAMP", "TIME")):
        return False
    if int(metadata.num_rows) == 0:
        return False
    saw_group = False
    for group_index in range(metadata.num_row_groups):
        group = metadata.row_group(group_index)
        if int(group.num_rows) == 0:
            continue
        stats = None
        for col_index in range(group.num_columns):
            chunk = group.column(col_index)
            parts = path_parts(chunk.path_in_schema)
            if len(parts) == 1 and parts[0] == name:
                stats = chunk.statistics
                break
        if stats is None or not stats.has_min_max:
            return True
        try:
            minimum = int(stats.min)
            maximum = int(stats.max)
        except (TypeError, ValueError):
            return True
        if minimum > maximum or minimum < -MAX_SAFE_INTEGER or maximum > MAX_SAFE_INTEGER:
            return True
        saw_group = True
    return not saw_group


def classify_parquet_column(
    field: pa.Field, physical_type: str, logical_type: str, unsafe: bool
) -> tuple[str, bool]:
    type_ = field.type
    if arrow_nested(type_):
        return "string", False
    if pa.types.is_boolean(type_) or physical_type == "BOOLEAN":
        return "boolean", False
    if (
        pa.types.is_floating(type_)
        or pa.types.is_decimal(type_)
        or logical_type in ("FLOAT16",) or logical_type.startswith("DECIMAL(")
    ):
        return "number", True
    if physical_type == "INT32":
        if arrow_temporal(type_) or logical_type in ("DATE",) or logical_type.startswith("TIME"):
            return "string", False
        return "number", True
    if physical_type == "INT64":
        if arrow_temporal(type_) or logical_type.startswith(("TIMESTAMP", "TIME")):
            return "string", False
        return ("string", False) if unsafe else ("number", True)
    return "string", False


def iso_datetime(value: dt.datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=dt.timezone.utc)
    else:
        value = value.astimezone(dt.timezone.utc)
    millis = value.microsecond // 1000
    return value.strftime("%Y-%m-%dT%H:%M:%S") + f".{millis:03d}Z"


def iso_date(value: dt.date) -> str:
    return f"{value.isoformat()}T00:00:00.000Z"


def hex_bytes(value: bytes) -> str:
    return "0x" + value.hex()


def convert_nested(value: Any, type_: pa.DataType) -> Any:
    if value is None:
        return None
    if pa.types.is_list(type_) or pa.types.is_large_list(type_) or pa.types.is_fixed_size_list(type_):
        element_type = type_.value_type
        return [convert_nested(item, element_type) for item in value]
    if pa.types.is_struct(type_):
        if isinstance(value, dict):
            items = value.items()
        else:
            items = ((field.name, getattr(value, field.name)) for field in type_)
        field_types = {field.name: field.type for field in type_}
        return {
            key: convert_nested(item, field_types[key])
            for key, item in items
        }
    if pa.types.is_map(type_):
        key_type = type_.key_type
        item_type = type_.item_type
        result: dict[str, Any] = {}
        for key, item in value:
            converted_key = convert_nested(key, key_type)
            if not isinstance(converted_key, str):
                converted_key = str(converted_key)
            result[converted_key] = convert_nested(item, item_type)
        return result
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        # OrbitKit's JSON.stringify replacer converts nested BigInt values to strings.
        if pa.types.is_int64(type_) or pa.types.is_uint64(type_):
            return str(value)
        return value
    if isinstance(value, float):
        return value
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, dt.datetime):
        return iso_datetime(value)
    if isinstance(value, dt.date):
        return iso_date(value)
    if isinstance(value, dt.time):
        millis = value.microsecond // 1000
        return value.strftime("%H:%M:%S") + f".{millis:03d}"
    if isinstance(value, (bytes, bytearray)):
        return hex_bytes(bytes(value))
    if isinstance(value, str):
        return value
    return str(value)


def convert_parquet_cell(
    value: Any, field: pa.Field, unsafe: bool
) -> tuple[Any, str | None]:
    """Return (golden value, special) where special is Infinity/-Infinity/NaN."""
    if value is None:
        return None, None
    type_ = field.type
    if arrow_nested(type_):
        return convert_nested(value, type_), None
    if isinstance(value, bool):
        return value, None
    if isinstance(value, int):
        if unsafe:
            return str(value), None
        return int(value), None
    if isinstance(value, float):
        if math.isnan(value):
            return None, "NaN"
        if math.isinf(value):
            return None, "Infinity" if value > 0 else "-Infinity"
        return value, None
    if isinstance(value, Decimal):
        return float(value), None
    if isinstance(value, dt.datetime):
        return iso_datetime(value), None
    if isinstance(value, dt.date):
        return iso_date(value), None
    if isinstance(value, dt.time):
        millis = value.microsecond // 1000
        return value.strftime("%H:%M:%S") + f".{millis:03d}", None
    if isinstance(value, (bytes, bytearray)):
        return hex_bytes(bytes(value)), None
    if isinstance(value, str):
        return value, None
    return str(value), None


def process_parquet(path: Path) -> dict[str, Any]:
    pf = pq.ParquetFile(path)
    metadata = pf.metadata
    arrow_schema = pf.schema_arrow
    leaves = leaf_columns(pf)
    row_count = int(metadata.num_rows)
    codecs: list[str] = []
    for group_index in range(metadata.num_row_groups):
        group = metadata.row_group(group_index)
        for col_index in range(group.num_columns):
            compression = group.column(col_index).compression
            if compression not in codecs:
                codecs.append(compression)

    columns: list[dict[str, Any]] = []
    unsafe_flags: list[bool] = []
    for index, field in enumerate(arrow_schema):
        name = field.name
        if arrow_nested(field.type):
            physical_type = "GROUP"
            logical_type = normalize_logical(None, field)
        else:
            leaf = next(
                (candidate for candidate in leaves if path_parts(candidate.path)[0] == name),
                None,
            )
            if leaf is None:
                raise RuntimeError(f"{path}: no Parquet leaf column found for {name!r}")
            physical_type = str(leaf.physical_type)
            logical_type = normalize_logical(leaf, field)
        type_label = (
            f"{physical_type} ({logical_type})"
            if logical_type and logical_type != physical_type
            else physical_type
        )
        unsafe = parquet_unsafe_int64(metadata, name, physical_type, logical_type)
        kind, plottable = classify_parquet_column(field, physical_type, logical_type, unsafe)
        unsafe_flags.append(unsafe)
        columns.append(
            {
                "index": index,
                "name": name,
                "arrowType": str(field.type),
                "physicalType": physical_type,
                "logicalType": logical_type,
                "type": type_label,
                "nullable": bool(field.nullable),
                "compression": column_compressions(metadata, name),
                "unsafeInt64": unsafe,
                "kind": kind,
                "plottable": plottable,
            }
        )

    table = pf.read()
    rows: list[dict[str, Any]] = []
    null_positions: list[dict[str, Any]] = []
    non_finite_positions: list[dict[str, Any]] = []
    cell_values: list[list[Any]] = []
    for row in range(row_count):
        values: list[Any] = []
        for col_index, field in enumerate(arrow_schema):
            raw = table.column(col_index)[row].as_py()
            value, special = convert_parquet_cell(raw, field, unsafe_flags[col_index])
            if raw is None:
                null_positions.append(
                    {"row": row, "column": col_index, "name": field.name}
                )
            if special is not None:
                non_finite_positions.append(
                    {
                        "row": row,
                        "column": col_index,
                        "name": field.name,
                        "value": special,
                    }
                )
            values.append(value)
        cell_values.append(values)
        rows.append({"row": row, "values": values})

    numeric_columns: list[dict[str, Any]] = []
    for col_index, column in enumerate(columns):
        if not column["plottable"]:
            continue
        values: list[Any] = []
        finite_values: list[int | float] = []
        for row in range(row_count):
            value = cell_values[row][col_index]
            if value is None:
                values.append(None)
            else:
                values.append(value)
                finite_values.append(value)
        finite_count = len(finite_values)
        numeric_columns.append(
            {
                "index": col_index,
                "name": column["name"],
                "finiteCount": finite_count,
                "nullCount": row_count - finite_count,
                "min": min(finite_values) if finite_values else None,
                "max": max(finite_values) if finite_values else None,
                "values": values,
            }
        )

    return {
        "path": rel_path(path),
        "rowCount": row_count,
        "columnCount": len(columns),
        "rowGroupCount": int(metadata.num_row_groups),
        "createdBy": str(metadata.created_by or ""),
        "codecs": codecs,
        "columns": columns,
        "rows": rows,
        "nullPositions": null_positions,
        "nonFinitePositions": non_finite_positions,
        "numericColumns": numeric_columns,
    }


def main() -> None:
    import astropy
    import pyarrow

    for path in VOTABLE_INPUTS + PARQUET_INPUTS:
        if not path.exists():
            raise SystemExit(f"Missing golden input: {path}")

    votable_files = [process_votable(path) for path in VOTABLE_INPUTS]
    write_golden(
        VOTABLE_OUT,
        {"schemaVersion": 1, "files": votable_files},
    )
    print(
        f"Wrote {VOTABLE_OUT} ({len(votable_files)} files, "
        f"{sum(len(f['tables']) for f in votable_files)} tables) "
        f"[astropy {astropy.__version__}]"
    )

    parquet_files = [process_parquet(path) for path in PARQUET_INPUTS]
    write_golden(
        PARQUET_OUT,
        {"schemaVersion": 1, "files": parquet_files},
    )
    print(
        f"Wrote {PARQUET_OUT} ({len(parquet_files)} files) "
        f"[pyarrow {pyarrow.__version__}]"
    )


if __name__ == "__main__":
    main()
