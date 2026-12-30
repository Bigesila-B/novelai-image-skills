"""Local codec and geometry checks using tiny, synthetic in-memory images."""

import io
from pathlib import Path
import runpy
import unittest

from PIL import Image, PngImagePlugin, features


helper = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts" / "prepare-reference.py"))
prepare = helper["prepare"]


def encoded(image, fmt, **options):
    data = io.BytesIO()
    image.save(data, format=fmt, **options)
    return data.getvalue()


class TestReferenceImages(unittest.TestCase):
    def test_png_preserves_proportions_pads_black_and_strips_metadata(self):
        src = Image.new("RGB", (32, 8), (250, 100, 70))
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "must-not-travel")
        out = prepare(encoded(src, "PNG", pnginfo=info), "v4.5")
        self.assertEqual(out.size, (1536, 1024))
        self.assertEqual(out.getbbox(), (0, 320, 1536, 704))
        self.assertEqual(out.getpixel((0, 0)), (0, 0, 0))
        self.assertNotIn(b"must-not-travel", encoded(out, "PNG"))

    def test_jpeg_orientation_precedes_canvas_choice(self):
        src = Image.new("RGB", (30, 20), "red")
        exif = src.getexif()
        exif[274] = 6
        out = prepare(encoded(src, "JPEG", exif=exif.tobytes()), "v4.5")
        self.assertEqual(out.size, (1024, 1536))
        self.assertFalse(out.getexif())

    @unittest.skipUnless(features.check("webp"), "Pillow without WebP")
    def test_v5_preserves_webp_alpha_and_crops_to_a_nearby_aspect(self):
        src = Image.new("RGBA", (48, 32), (10, 20, 30, 120))
        out = prepare(encoded(src, "WEBP", lossless=True), "v5")
        self.assertLessEqual(out.width * out.height, 1024**2)
        self.assertAlmostEqual(out.width / out.height, 1.5, delta=0.07)
        self.assertEqual(out.getchannel("A").getextrema(), (120, 120))

    def test_animated_png_is_not_silently_reduced_to_the_first_frame(self):
        frame = Image.new("RGB", (10, 10), "green")
        other = Image.new("RGB", (10, 10), "blue")
        raw = encoded(frame, "PNG", save_all=True, append_images=[other])
        with self.assertRaisesRegex(ValueError, "animated"):
            prepare(raw, "v5")

    def test_corrupt_png_is_rejected(self):
        raw = encoded(Image.new("RGB", (5, 3), "red"), "PNG")
        with self.assertRaises((OSError, SyntaxError)):
            prepare(raw[:35], "v4.5")


if __name__ == "__main__":
    unittest.main()
