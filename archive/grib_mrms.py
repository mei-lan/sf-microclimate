"""Read one regularly spaced MRMS GRIB2 field with PNG packing (template 5.41)."""
import io
import struct

from PIL import Image


def unpack(data):
    if data[:4] != b'GRIB' or data[7] != 2 or data[-4:] != b'7777':
        raise ValueError('Incomplete GRIB2 message')
    result = {}
    pos = 16
    while pos < len(data) - 4:
        size, kind = struct.unpack_from('>IB', data, pos)
        if size < 5 or pos + size > len(data) - 4:
            raise ValueError('Invalid GRIB2 section length')
        section = memoryview(data)[pos:pos + size]
        if kind == 3:
            if struct.unpack_from('>H', section, 12)[0] != 0 or section[71] != 0:
                raise ValueError('Unsupported grid or scan order')
            result['ni'], result['nj'] = struct.unpack_from('>II', section, 30)
            lat, lon = struct.unpack_from('>iI', section, 46)
            di, dj = struct.unpack_from('>II', section, 63)
            result.update(la1=lat/1e6, lo1=lon/1e6, di=di/1e6, dj=dj/1e6)
        elif kind == 5:
            if struct.unpack_from('>H', section, 9)[0] != 41:
                raise ValueError('Expected PNG-packed reflectivity')
            reference, binary, decimal = struct.unpack_from('>fHH', section, 11)
            # GRIB scale factors use sign-magnitude representation.
            def signed(n):
                return -(n & 0x7fff) if n & 0x8000 else n
            result.update(reference=reference, binary=signed(binary), decimal=signed(decimal))
        elif kind == 7:
            result['png'] = section[5:]
        pos += size
    return result


def values(grid):
    image = Image.open(io.BytesIO(grid['png']))
    return image, lambda pixel: (grid['reference'] + pixel * 2**grid['binary']) / 10**grid['decimal']
