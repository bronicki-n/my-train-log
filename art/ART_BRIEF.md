# Car art brief

You are making the car pictures for **My Train Log**, a public website (GitHub Pages, this repository) where the
owner logs his real Amtrak and VIA Rail rides. Each car family gets one picture, shown wherever a leg records which
car someone rode. The pictures in `art/` today are rough placeholders; replace them.

Read this file, `art/CREDITS.md` and `data/equipment_types.csv`. Change nothing outside the files listed under
"What you may change".

## The seven pictures

One side view per family. Draw the car type named, accurately enough that a railfan recognises it.

| File | Family | Railway | Picture this car | Recognise it by |
|---|---|---|---|---|
| `superliner.svg` | Superliner | Amtrak | Superliner sleeper or coach | Bi-level, about 16 ft tall (the tallest car here). Stainless steel sides with a painted band. Large upper-level windows in a long row; small lower-level windows; one side door in the middle of the lower level; no end doors on the lower level. |
| `viewliner.svg` | Viewliner | Amtrak | Viewliner II sleeper | Single-level, stainless. Two rows of windows: a normal row and a row of small windows above it (for the upper berths). End doors at both ends. |
| `amfleet.svg` | Amfleet | Amtrak | Amfleet coach | Single-level, rounded "tube" body with fluted stainless sides; small windows with rounded corners spaced evenly; doors at both ends. |
| `budd-via.svg` | VIA stainless (Budd) | VIA Rail | 1950s Budd sleeper or coach of the Canadian (Manor or coach) | Fluted stainless sides; windows in a long row; a blue and yellow band at the letterboard. Not a dome or Park car: it stands for the whole family. |
| `venture.svg` | Venture | VIA Rail | Siemens Venture coach (Corridor, from 2022) | Modern, smooth sides, very large windows, low floor; VIA's current livery. |
| `lrc.svg` | LRC | VIA Rail | LRC coach | Low, rounded body that narrows towards the roof; one long ribbon of windows. |
| `renaissance.svg` | Renaissance | VIA Rail | Renaissance sleeper or coach | Single-level, shorter than the others (about 75 ft against 85 ft); flat painted sides in VIA's darker Renaissance scheme; small square windows. |

Check each one against photographs before drawing; the "recognise it by" notes are a start, not the whole truth.
Paint schemes are the railways' current ones unless the owner says otherwise.

## The format

- **Prefer SVG**, hand-drawn or generated as clean vector paths. `viewBox="0 0 340 120"` for every file, so all seven
  line up. PNG is acceptable if you source a picture you cannot redraw: 1020 x 360 pixels, transparent background.
- **Side elevation**, the car's left side, no perspective. Rails and wheels at the bottom; a little empty margin.
- **One scale for all seven**: an 85 ft car spans about 324 units of the 340 width; the Renaissance car is shorter
  in proportion; height follows the real car (the Superliner much taller than the single-level cars).
- **Transparent background**, no ground, sky or shadow: the pictures sit on a pale grey page (#f8f9f9) and on
  white table rows.
- Simple and flat enough to read at **46 px wide** (that is how big they are in a leg's "Aboard" table); the
  Equipment page shows them at 150 px. Keep each file under 150 KB.
- **No logos, wordmarks or lettering** (no "AMTRAK", no VIA logo, no car names): colours and stripes only.
- No `<script>`, no links to other files or fonts, no embedded fonts.
- Each `<svg>` gets `role="img"` and an `aria-label` naming the car.

## Where pictures come from

The repository is public, so every picture must be one of:

1. **Drawn by you** for this project (best: consistent style, no licence questions);
2. **Public domain** (for example a US government work), or
3. **Openly licensed** (CC0, CC BY, CC BY-SA) with the licence followed: name the author and licence in
   `art/CREDITS.md`, and for BY-SA note that the file is shared under the same licence.

Not allowed: pictures copied from Amtrak's or VIA's websites, model-train makers, stock-photo sites or anything
"all rights reserved"; photos with people in them; pictures traced from a copyrighted drawing.

Record every file in `art/CREDITS.md`, original drawings included.

## What you may change

- The seven files above (same names). If one becomes a PNG, rename it (`superliner.png`) and update the `art`
  column for every row of that family in `data/equipment_types.csv`: change only that column.
- `art/CREDITS.md`.
- Nothing else: in particular never touch `data/legs.csv`, `data/riders.csv` or `data/travelers.csv` (the
  owner's log), `network/`, `rules/`, `tools/` or `app/`.

## How to check your work

1. `python3 tools/check_art.py` checks every picture the app uses: it exists, its shape and size, no scripts or
   outside links, no lettering, and an entry in `art/CREDITS.md`. Fix everything it reports.
2. `python3 -m http.server 8000` in the repository, then open `http://localhost:8000/art/preview.html`: every family
   at the sizes the app uses, side by side at one scale. They should look like one set.
3. Open `http://localhost:8000/` and the Equipment tab.

## Handing it back

Work on a branch named `car-art`, commit each picture separately ("Draw the Superliner car"), and open a pull
request into `main` with the preview page's screenshot in the description. Don't merge it: the owner reviews it and
merges. (Merging publishes the site.)
