#!/usr/bin/env python3
"""Mask captured component bounds, then export alpha WebP at both densities.

Requires Pillow. Coordinates are CSS pixels in the 1x captures. Feed fresh 2x
captures; recompressing repeatedly degrades them. Modal captures use a strict
rounded mask, not a key, so blurred backdrops cannot survive in the corners.
"""
from pathlib import Path
import sys
from PIL import Image, ImageDraw, ImageChops

ROOT = Path(__file__).resolve().parents[1] / 'public/docs/assets/landing'
# (left, top, right, bottom, radius) in CSS pixels.
BOUNDS = {
    'overview-mobile': [(0, 0, 316, 242, 8), (0, 258, 316, 372, 8)],
    'plan-mobile': [(0, 0, 314, 555, 8), (26, 577, 314, 835, 8)],
    'web-log': [(16, 16, 528, 684, 20)],
    'web-rules': [(12, 7, 780, 551, 20)],
    'web-insights-focus': [(32, 32, 1152, 442, 8)],
    'web-accounts-focus': [(32, 32, 1152, 540, 8)],
    'web-plan-focus': [(32, 32, 840, 522, 8), (864, 32, 1152, 261, 8)],
    'web-review-focus': [(32, 127, 1152, 290, 8)],
    'web-overview-focus': [(28, 158, 769, 380, 8), (785, 158, 1148, 380, 8),
                           (28, 397, 397, 435, 6), (404, 397, 772, 435, 6),
                           (28, 501, 1148, 840, 8)],
    'web-activity': [(0, 187, 1120, 680, 20), (0, 80, 384, 116, 18),
                     (529, 84, 607, 112, 14), (1006, 84, 1120, 112, 14)],
}
STRICT = {'web-log', 'web-rules', 'plan-mobile', 'web-insights-focus',
          'web-accounts-focus', 'overview-mobile', 'web-plan-focus'}
TEXT = {
    'web-review-focus': [(32, 32, 750, 116)],
    'web-overview-focus': [(28, 24, 1148, 64), (28, 100, 1148, 136), (40, 454, 150, 474)],
    'web-activity': [(0, 0, 1120, 36), (396, 84, 735, 116), (0, 132, 600, 171)],
}


def mask_capture(image, name):
    image = image.convert('RGBA')
    w, h = image.size
    scale = 2  # Capture is 2x; draw at 4x CSS pixels so edges get coverage alpha.
    mask = Image.new('L', (w * scale, h * scale))
    draw = ImageDraw.Draw(mask)
    for x0, y0, x1, y1, radius in BOUNDS[name]:
        draw.rounded_rectangle((x0 * 4, y0 * 4, x1 * 4 - 1, y1 * 4 - 1),
                               radius=radius * 4, fill=255)
    mask = mask.resize((w, h), Image.Resampling.LANCZOS)
    if name not in STRICT:
        # Key the flat background out of TEXT regions only, so no page slab remains.
        rgb = image.convert('RGB')
        samples = {'overview-mobile': (0, 250), 'web-activity': (1150, 0)}
        bx, by = samples.get(name, (0, 0))
        background = rgb.getpixel((bx * 2, by * 2))
        pixels = rgb.load()
        alpha = mask.load()
        for x0, y0, x1, y1 in TEXT[name]:
            for y in range(y0 * 2, min(h, y1 * 2)):
                for x in range(x0 * 2, min(w, x1 * 2)):
                    if alpha[x, y] < 255:
                        distance = max(abs(pixels[x, y][i] - background[i]) for i in range(3))
                        # Suppress compression noise in the flat page background.
                        keyed = 0 if distance <= 6 else min(255, (distance - 6) * 16)
                        alpha[x, y] = max(alpha[x, y], keyed)
    image.putalpha(ImageChops.multiply(image.getchannel('A'), mask))
    return image


if __name__ == '__main__':
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT
    for name in BOUNDS:
        for theme in ('', '-dark'):
            stem = name + theme
            image = mask_capture(Image.open(source / (stem + '@2x.webp')), name)
            # Lossless prevents fresh grey ringing along the alpha edge.
            image.save(ROOT / (stem + '@2x.webp'), lossless=True, method=6)
            image.resize((image.width // 2, image.height // 2), Image.Resampling.LANCZOS).save(
                ROOT / (stem + '.webp'), lossless=True, method=6)
            print(stem)
