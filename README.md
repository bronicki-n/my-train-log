# My Train Log

A log of real Amtrak and VIA Rail rides: each leg, who was aboard, the car and room, and the railroads under the wheels, on a map
you can colour by month, today's track owner, fallen flag (the railroad that owned the line around 1950) or train.

The site is the repository itself, served by GitHub Pages: `https://bronicki-n.github.io/my-train-log/`.

## Using it

- **Log** lists the legs by month, with miles and the share of Amtrak's network ridden. **Log a leg** asks for the
  date, train (number or name), where you got on and off, who rode, and for each traveler the car type, series
  (Superliner I or II, if known), car number (optional; typing it fills in the type and series), accommodation and
  room or seat. Tick "It ran off its normal route" for a detour and give the stations it went by.
- The **map** draws every leg over the Amtrak network. Tap a line to see its subdivision, owner, fallen flag and the
  legs that used it. Tap a legend row to hide that colour.
- **Stats**, **Travelers** and **Equipment** filter by traveler, year and railway.
- VIA Rail trains are typed as `VIA 1`, `VIA 14`... (or by name: The Canadian, The Ocean), so they never clash with
  Amtrak's numbers. Stations shared by both railways are one station that answers to both codes (Toronto is `TWO`
  or `TRTO`).
- **Settings** holds the GitHub token that lets this browser save. Without one the site is read-only; edits made
  without a token wait on that device until one is added.

## Saving

Each save is one commit to `data/` through GitHub's API, made from the browser with a fine-grained personal access
token (this repository only, Contents: read and write). The app reads the files fresh from the repository first and
replays your change on top, so two devices don't overwrite each other. The token never leaves the browser it was
typed into.

## Files

| Path | What it is |
|---|---|
| `data/legs.csv` | One row per leg: `leg_id, date (YYYY-MM-DD), train, from, to, via, detour_note, notes`. `from`/`to`/`via` are Amtrak station codes. |
| `data/riders.csv` | One row per traveler per leg: `leg_id, traveler, car_type, generation, car_number, accommodation, room`. |
| `data/travelers.csv` | `id, name, short, relation, colour`. |
| `data/equipment_types.csv` | Car types (Superliner, Viewliner, Amfleet families), the art for each, and their accommodations. Add rows to add types. |
| `data/car_series.csv` | Car number ranges, so a number fills in its type and series. |
| `data/config.json` | Site title, repository and branch. |
| `network/` | The Amtrak network, built by `tools/build_network.py` (below). The app only reads it. |
| `rules/flag_rules.csv` | Big-box fallen-flag rules (owner + subdivision + optional box). |
| `rules/extra_stations.csv` | Station coordinates Log Studio's station list lacks. |
| `rules/extra_trains.csv` | Trains missing from Log Studio's timetable file (the Gold Runner, which Amtrak publishes in a separate feed): number, name, stops in order. |
| `rules/via_stations.csv`, `rules/via_trains.csv` | VIA Rail's stations and trains, made from VIA's timetable feed by `tools/import_via.py`. |
| `rules/hop_steer.csv` | Keeps a station-to-station hop off one railroad's track (the Canadian's directional running in the Fraser and Thompson canyons: westbound on CN, eastbound on CP). |
| `rules/extra_track.csv` | Track to add beyond today's Amtrak routes (for detours or old routes). |
| `art/` | One picture per car family (seven: three Amtrak, four VIA). `art/ART_BRIEF.md` is the brief for replacing them, `art/CREDITS.md` records where each came from, `art/preview.html` shows them at the app's sizes and `tools/check_art.py` checks them. |
| `app/`, `index.html`, `vendor/` | The site: plain JavaScript modules, Leaflet 1.9.4, Public Sans and Barlow Condensed (all served from here; nothing loads from elsewhere except the optional OpenStreetMap background). |

## The network and fallen flags

`network/` is built from Log Studio's track data: the NARN rail network (USDOT/FRA, public domain), Amtrak's
stopping patterns, and Log Studio's own fallen-flag rules (`map_data/fallen_flags.csv`). Every train's
stop-to-stop hops are routed over the network; only track those hops use is kept, split at stations into 8,192
segments (about 21,300 miles). Every station in Log Studio's list (plus `rules/extra_stations.csv`) is placed on that track, so a leg can start or end at any of them, timetabled stop or not. Each segment's today owner and fallen flag are then **locked** into
`network/segments.json`: Log Studio's rules first, then `rules/flag_rules.csv`, then a neighbour rule for short
unnamed links. `network/coverage.md` shows where every flag came from and what each box rule set.

To rebuild after changing rules (or after Log Studio's track data changes), on a machine with the Log folder:

```
python3 tools/build_network.py --studio "/Users/nadav/Desktop/Eclipse/The Log"
```

Then commit `network/`. Python 3.9+ and nothing else.

When VIA changes its timetable, refresh its trains first (both files are public downloads):

```
curl -o viarail.zip https://www.viarail.ca/sites/all/files/gtfs/viarail.zip
curl -o admin1.geojson https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_1_states_provinces.geojson
python3 tools/import_via.py viarail.zip --provinces admin1.geojson
```

VIA trains are routed preferring track NARN marks for VIA. Each segment records which railway uses it, so the app
can say how much of Amtrak's network and of VIA's you have ridden.

A rule in `rules/flag_rules.csv`:

```
flag,owner,line,box,certainty,override,note
SP,UP,ROSEVILLE,,sure,,Roseville - Donner Pass - Reno (California Zephyr)
CP,CPKC,,-124 48.9 -122 49.5,likely,,Vancouver BC
```

`owner` is today's owner as NARN writes it (`BNSF`, `BNSF/UP`); `line` is the subdivision name or its first words;
`box` is west south east north. The first matching row wins; `override` = 1 lets it beat a Log Studio rule.

## Routing a leg

A leg on a timetabled train follows that train's stops (and its sister numbers: No. 4 for a No. 3 ride the other
way, No. 27 for the Empire Builder's Portland section). A detour, or a train not in today's timetable, takes the
shortest way over Amtrak track through the stations given in `via`. To route over track Amtrak doesn't use today,
add it to `rules/extra_track.csv` and rebuild.
