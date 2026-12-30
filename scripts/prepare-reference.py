"""Normalize a single reference from stdin to a metadata-free PNG on stdout."""

import io
import math
import sys
import warnings

try:
    from PIL import Image, ImageOps
except ImportError:
    sys.exit(3)
if not hasattr(Image, "Resampling"):
    sys.exit(3)


def canvas(width, height, family):
    aspect = math.log(width / height)
    if family == "v4.5":
        sizes = [(1024, 1536), (1472, 1472), (1536, 1024)]
    else:
        # V5 uses ~1 MP, in 64 px increments along the long side.
        sizes = []
        for side in range(1024, 4097, 64):
            short = 1024**2 // side // 64 * 64
            sizes.append((side, short))
            if side != short:
                sizes.append((short, side))
    return min(sizes, key=lambda size: abs(aspect - math.log(size[0] / size[1])))


def prepare(raw, family):
    stream = io.BytesIO(raw)
    formats = ("PNG", "JPEG", "WEBP")
    with Image.open(stream, formats=formats) as src:
        if getattr(src, "is_animated", False):
            raise ValueError("animated")
        src.verify()
    stream.seek(0)
    with Image.open(stream, formats=formats) as src:
        image = ImageOps.exif_transpose(src).convert("RGBA")
    target = canvas(*image.size, family)
    if family == "v4.5":
        fitted = ImageOps.contain(image, target, Image.Resampling.LANCZOS)
        out = Image.new("RGB", target, "black")
        offset = ((target[0] - fitted.width) // 2, (target[1] - fitted.height) // 2)
        out.paste(fitted, offset, fitted.getchannel("A"))
    else:
        out = ImageOps.fit(image, target, Image.Resampling.LANCZOS)
    out.info.clear()
    return out


if __name__ == "__main__":
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    try:
        prepare(sys.stdin.buffer.read(), sys.argv[1]).save(sys.stdout.buffer, format="PNG")
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError,
            Image.DecompressionBombWarning):
        sys.exit(2)
