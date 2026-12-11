"""Tiny Mapbox Vector Tile reader, enough for tiles that only hold point features.

Avoids pulling in protobuf and geometry libraries for one layer of points.
Returns (tile_x, tile_y, properties) per feature, in tile units (0..extent, y down).
"""

import struct


def _varint(b: bytes, i: int) -> tuple[int, int]:
    result = shift = 0
    while True:
        c = b[i]
        i += 1
        result |= (c & 0x7F) << shift
        if c < 0x80:
            return result, i
        shift += 7


def _fields(b: bytes):
    i = 0
    while i < len(b):
        key, i = _varint(b, i)
        field, wire = key >> 3, key & 7
        if wire == 0:
            value, i = _varint(b, i)
        elif wire == 2:
            n, i = _varint(b, i)
            value, i = b[i : i + n], i + n
        elif wire == 1:
            value, i = b[i : i + 8], i + 8
        elif wire == 5:
            value, i = b[i : i + 4], i + 4
        else:
            raise ValueError(f"unsupported wire type {wire}")
        yield field, value


def _zigzag(n: int) -> int:
    return (n >> 1) ^ -(n & 1)


def decode_points(tile: bytes) -> tuple[list[tuple[int, int, dict]], int]:
    """All point features of all layers, plus the tile extent."""
    out: list[tuple[int, int, dict]] = []
    extent = 4096
    for field, layer in _fields(tile):
        if field != 3:  # layers
            continue
        keys: list[str] = []
        values: list = []
        features: list[bytes] = []
        for lf, lv in _fields(layer):
            if lf == 3:
                keys.append(lv.decode())
            elif lf == 4:
                for vf, vv in _fields(lv):
                    if vf == 1:
                        values.append(vv.decode())
                    elif vf == 2:
                        values.append(struct.unpack("<f", vv)[0])
                    elif vf == 3:
                        values.append(struct.unpack("<d", vv)[0])
                    elif vf in (4, 5):
                        values.append(vv)
                    elif vf == 6:
                        values.append(_zigzag(vv))
                    elif vf == 7:
                        values.append(bool(vv))
                    else:
                        values.append(None)
            elif lf == 5:
                extent = lv
            elif lf == 2:
                features.append(lv)
        for fb in features:
            tags: list[int] = []
            geom = b""
            for ff, fv in _fields(fb):
                if ff == 2:  # packed tag pairs
                    j = 0
                    while j < len(fv):
                        t, j = _varint(fv, j)
                        tags.append(t)
                elif ff == 4:
                    geom = fv
            if not geom:
                continue
            command, j = _varint(geom, 0)
            if command & 7 != 1:  # MoveTo: the first (only) point
                continue
            x, j = _varint(geom, j)
            y, j = _varint(geom, j)
            props = {keys[tags[k]]: values[tags[k + 1]] for k in range(0, len(tags) - 1, 2)}
            out.append((_zigzag(x), _zigzag(y), props))
    return out, extent
