# Grundstück Atlas

A web app for the iPhone (installable from Safari) to keep an overview of your
own parcels on the official Bavarian parcel map and to find boundary stones
in the field with GPS.

**Open the app:** https://dr-muh.github.io/bavarian-parcel-map/
(on the iPhone, open it in Safari, then Share → "Add to Home Screen")

- **Map:** aerial photo (DOP) or topographic map, with the official parcel
  lines (ALKIS Parzellarkarte) on top, from the open data services of the
  Bayerische Vermessungsverwaltung (CC BY 4.0).
- **Long-press the map:** shows the Gemarkung and Gemeinde at that spot and
  detects the outline of the parcel under your finger (area, perimeter,
  corners). One tap adds it to your parcels.
- **Save parcels:** trace the corners on the parcel map (red cross plus
  "＋ Corner", or tap the map), record them on site with GPS, or import them.
  Each parcel has a name, Gemarkung, Flurstück number, notes, area and
  perimeter.
- **Find corners:** arrow, distance and GPS accuracy to the selected corner.
  "Mark found" averages the GPS position for 20 s and saves where the stone
  really is, including its offset from the map position.
- **Walk the boundary:** distance to the nearest boundary line, and whether
  you're inside or outside the parcel.
- **Offline:** "Save map offline" downloads the aerial photo, map and parcel
  lines around your parcels (zoom 12–19). The app itself also works without
  signal.
- **Import / export:** GeoJSON (also as a full backup), KML (for example a
  drawing exported from BayernAtlas), and coordinate lists (UTM32 / lat-lng,
  one point per line, such as from the Vermessungsamt).

## Why do I have to trace the parcels myself?

Bavaria publishes the parcel map openly only as an image, with no parcel
numbers or geometry. Long-pressing a parcel works around this: the app
fetches the parcel lines as a picture, fills the area around your finger up
to the drawn lines and follows its border. That outline is only as good as the
Parzellarkarte itself. In built-up areas, building outlines split a plot into
pieces, so it works best for fields and forest. The Gemarkung comes from the
open administrative boundaries service. The Flurstück number is not open
data (the open parcel map is published without it), so type it in from your
Grundsteuerbescheid, Grundbuchauszug or BayernAtlas; it is then shown inside
the parcel on the map.

The exact parcel outlines as data (ALKIS vector data, or the corner
coordinates) are sold by the local Amt für Digitalisierung,
Breitband und Vermessung or through GeodatenOnline for a small fee. They can
be imported here: Shape/GeoPackage after converting to GeoJSON in QGIS, or
coordinate lists directly.

## Accuracy

- The Parzellarkarte is only "conditionally suitable for measurement". In
  forest areas the boundaries often come from old maps and can be off by
  several metres.
- iPhone GPS under trees: typically ±5–15 m. Stand still and wait for the
  accuracy shown to improve.
- The compass is corrected from magnetic to true north (default declination
  4.3° east, adjustable under ⋯ More).
- Only the Vermessungsamt can establish a legally binding boundary
  (Grenzfeststellung / Grenzanzeige).

## Running it

This is plain HTML/JS with no build step. GPS and the compass only work over
**HTTPS** (or `localhost`).

```sh
python3 -m http.server 8765    # then open http://localhost:8765
```

On the iPhone it has to be served over HTTPS, for example with GitHub Pages
(Settings → Pages → Deploy from branch `main`). Then open the page in Safari →
Share → "Add to Home Screen".

After any change to the app files, bump `VERSION` in [sw.js](sw.js) so
installed copies update.

## Tests

```sh
python3 -m http.server 8765
# open in a browser: http://localhost:8765/tests/test.html
```

Coordinate conversion is checked against PROJ (`cs2cs`) reference values.
Screenshots with demo data and a simulated GPS position:
`python3 tests/make_harness.py`, then open
`tests/_harness.html?view=detail|finder|walk|draw|edit|menu`.

## Structure

| File | Contents |
|---|---|
| `js/app.js` | UI: map, parcel list and detail, drawing, finder, menu |
| `js/geo.js` | UTM32 ↔ lat/lng, distance, bearing, area, nearest boundary |
| `js/finder.js` | GPS, compass, wake lock, position averaging |
| `js/layers.js` | Map services (WMTS/WMS) and tile URLs |
| `js/offline.js` | Tile download for offline use |
| `js/io.js` | Import/export: GeoJSON, KML, coordinate lists |
| `js/store.js` | Storage on the device (localStorage) |
| `sw.js` | Service worker: offline app and tile cache |

Data: © Bayerische Vermessungsverwaltung – [geodaten.bayern.de](https://geodaten.bayern.de/opengeodata/), CC BY 4.0.
Map library: [Leaflet](https://leafletjs.com) 1.9.4 (BSD-2), in `vendor/`.
