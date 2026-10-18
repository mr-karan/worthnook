#!/usr/bin/env python3
"""Export the iPhone docs captures from an xcresult attachment export.

Usage: python3 website/scripts/export-ios-screenshots.py <attachment-directory>
DocsScreenshotUITests captures them on an iPhone 17 Pro with the seeded demo
household and a 9:41 status bar. Attachments are named activity, log, overview
and plan, each with a -dark twin. Log is also the landing page's iPhone shot.
"""
import json
import sys
from pathlib import Path
from PIL import Image

source = Path(sys.argv[1])
assets = Path(__file__).resolve().parents[1] / 'public/docs/assets'
destinations = {'activity': ['ios/activity'], 'log': ['ios/log', 'landing/ios-log'],
                'overview': ['ios/overview'], 'plan': ['ios/plan']}
names = {name + theme for name in destinations for theme in ('', '-dark')}
# Pages show the capture at 260 CSS px, so 804 px stays sharp at 3x.
size = (804, 1748)
found = set()
for test in json.loads((source / 'manifest.json').read_text()):
    for attachment in test['attachments']:
        name = attachment['suggestedHumanReadableName'].split('_0_')[0]
        if name not in names:
            continue
        image = Image.open(source / attachment['exportedFileName']).convert('RGB')
        if image.width * 874 != image.height * 402:
            raise ValueError(f'{name}: capture does not have the 402:874 screen aspect')
        image = image.resize(size, Image.Resampling.LANCZOS)
        screen, _, theme = name.partition('-')
        for stem in destinations[screen]:
            target = assets / (stem + ('-' + theme if theme else '') + '.webp')
            target.parent.mkdir(parents=True, exist_ok=True)
            image.save(target, quality=88, method=6)
        found.add(name)
if found != names:
    raise ValueError(f'Missing captures: {sorted(names - found)}')
print(f'Exported {len(found)} light/dark captures.')
