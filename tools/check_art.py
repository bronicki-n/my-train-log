#!/usr/bin/env python3
"""Check the car pictures the app uses (the art column of data/equipment_types.csv).

    python3 tools/check_art.py

For each picture: it exists; SVG has viewBox 0 0 340 120, role and aria-label, no script, no outside links, no
embedded images or fonts, no text; PNG is 1020 x 360 with transparency; under 150 KB (PNG 400 KB); listed in
art/CREDITS.md. Exits 1 if anything fails. Standard library only.
"""
import csv
import os
import re
import struct
import sys
import xml.etree.ElementTree as ET

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def check_svg(path, errs, warns):
    raw = open(path, 'rb').read()
    if len(raw) > 150 * 1024:
        errs.append('larger than 150 KB (%d KB)' % (len(raw) // 1024))
    text = raw.decode('utf-8', 'replace')
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as e:
        errs.append('not valid SVG/XML: %s' % e)
        return
    if not root.tag.endswith('svg'):
        errs.append('root element is not <svg>')
    vb = re.split(r'[\s,]+', (root.get('viewBox') or '').strip())
    if vb != ['0', '0', '340', '120']:
        errs.append('viewBox is %r, not "0 0 340 120"' % root.get('viewBox'))
    if root.get('role') != 'img' or not root.get('aria-label'):
        errs.append('<svg> needs role="img" and an aria-label naming the car')
    tags = {el.tag.split('}')[-1] for el in root.iter()}
    if 'script' in tags or re.search(r'\bon\w+\s*=', text):
        errs.append('contains script or event handlers')
    if 'text' in tags or 'tspan' in tags:
        errs.append('contains text (no lettering, logos or names)')
    if 'image' in tags:
        errs.append('embeds a raster image (draw it, or deliver a PNG instead)')
    if 'foreignObject' in tags:
        errs.append('contains foreignObject')
    if re.search(r'(?:href|src)\s*=\s*["\'](?:https?:|//|data:)', text) or '@import' in text or '@font-face' in text:
        errs.append('links to or embeds outside files or fonts')


def check_png(path, errs, warns):
    raw = open(path, 'rb').read()
    if len(raw) > 400 * 1024:
        errs.append('larger than 400 KB (%d KB)' % (len(raw) // 1024))
    if raw[:8] != b'\x89PNG\r\n\x1a\n':
        errs.append('not a PNG file')
        return
    w, hgt, depth, ctype = struct.unpack('>IIBB', raw[16:26])
    if (w, hgt) != (1020, 360):
        errs.append('%d x %d pixels, not 1020 x 360' % (w, hgt))
    if ctype not in (4, 6) and b'tRNS' not in raw[:4096]:
        errs.append('no transparency (the background must be transparent)')


def main():
    rows = list(csv.DictReader(open(os.path.join(REPO, 'data', 'equipment_types.csv'), encoding='utf-8')))
    credits = open(os.path.join(REPO, 'art', 'CREDITS.md'), encoding='utf-8').read()
    by_file = {}
    for r in rows:
        by_file.setdefault(r['art'], set()).add(r['family'])
    failed = 0
    for art, fams in sorted(by_file.items()):
        errs, warns = [], []
        path = os.path.join(REPO, art)
        if len(fams) > 1:
            warns.append('used by several families: %s' % ', '.join(sorted(fams)))
        if not art.startswith('art/'):
            errs.append('should live in art/')
        if not os.path.exists(path):
            errs.append('file missing')
        elif art.endswith('.svg'):
            check_svg(path, errs, warns)
        elif art.endswith('.png'):
            check_png(path, errs, warns)
        else:
            errs.append('must be .svg or .png')
        name = os.path.basename(art)
        if '`%s`' % name not in credits and name not in credits:
            errs.append('no entry in art/CREDITS.md')
        elif re.search(r'`%s`[^\n]*To be replaced' % re.escape(name), credits):
            warns.append('still the placeholder (CREDITS.md says "To be replaced")')
        status = 'FAIL' if errs else 'ok  '
        failed += bool(errs)
        print('%s %-24s %s' % (status, art, ', '.join(sorted(fams))))
        for m in errs:
            print('       - ' + m)
        for m in warns:
            print('       . ' + m)
    print('\n%d of %d pictures need fixing.' % (failed, len(by_file)) if failed else '\nAll %d pictures pass.' % len(by_file))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
