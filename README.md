# Sightline

A free, offline-friendly RF line-of-sight planner. Place two sites on an OpenStreetMap map and it draws the terrain profile with earth curvature, the direct ray and the first Fresnel zone, then tells you whether the path is clear, how much it loses, which way each antenna should point (true and magnetic), how far up or down to tilt it, and how much gain each antenna really has towards the other end given its type and gain.

It is a static web page with no server side and no account. Everything runs in your browser.

## Run it

With Nix:

```
nix run .            # serves on http://127.0.0.1:8765/
nix run . -- 9000    # another port
nix flake check      # runs the test suite
```

`packages.<system>.web` is just the static files (`share/sightline`), for serving from nginx or any static host.

Without Nix, serve the `web/` folder with any static server (browsers do not load ES modules from `file://`), for example `python3 -m http.server -d web 8765`.

## Hosting

### GitHub Pages

`.github/workflows/pages.yml` runs the tests on every push and pull request, and publishes `web/` to GitHub Pages on every push to `main`. One-time setup: in the repository's Settings, Pages, set Source to "GitHub Actions". Free accounts need the repository to be public for Pages.

### Your own server (NixOS)

The flake has a NixOS module that serves the site with nginx, with a Let's Encrypt certificate and a Content-Security-Policy that only allows the map tile, terrain and Overpass hosts.

```nix
{
  inputs.sightline.url = "github:SethBennett2523/sightline";

  outputs = { nixpkgs, sightline, ... }: {
    nixosConfigurations.myserver = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        sightline.nixosModules.default
        {
          services.sightline = {
            enable = true;
            domain = "sightline.example.org";
          };
          security.acme = {
            acceptTerms = true;
            defaults.email = "you@example.org";
          };
        }
      ];
    };
  };
}
```

Options: `domain`, `enableACME` (default true), `openFirewall` (default true, TCP 80 and 443), `package`, and `mapTileHosts` and `dataHosts` (change these with the CSP if you point the app at your own tile or terrain servers). Point the domain's DNS at the server before the first deploy so the certificate can be issued. `nix flake check` evaluates the module and has nixpkgs check the generated nginx config.

Both can run at once. When you move off GitHub, you can either turn Pages off or set its custom domain to redirect.

## What it calculates

| Output | How |
| --- | --- |
| Distance, bearings | Great circle on a sphere (within about 0.1° and 0.1 % of WGS84 geodesics for paths under a few hundred km). Bearing from each end, true and 16-point compass. |
| Magnetic bearings | World Magnetic Model 2025 (valid 2025 to 2030) at each site, via the MIT-licensed `magvar` package. |
| Terrain profile | Terrain tiles (Terrarium PNG) from the AWS Open Data registry, bilinear interpolation, sampled every half pixel up to the sample limit. Earth bulge uses the effective earth radius factor k (4/3 by default). |
| Obstructions | Optional: buildings, woods and forests from OpenStreetMap via the Overpass API. Height from `height`, else `building:levels` × 3 m, else a default you set (8 m buildings, 15 m trees). Clutter within a set distance of each end is ignored so your own building does not block you. |
| Line of sight and Fresnel | Clearance of the ray above terrain + clutter + bulge at every sample, as a fraction of the first Fresnel zone radius. 60 % clearance is the usual target. |
| Diffraction loss | ITU-R P.526 Bullington equivalent knife edge with the J(v) approximation. |
| Link budget | Free-space loss + diffraction, transmit power, cable losses, and each antenna's gain towards the other end. Received level and margin for the chosen LoRa spreading factor, and the margin at every SF. Sensitivity is thermal noise + noise figure + the LoRa demodulation SNR limit (SF9 at 125 kHz gives −129.5 dBm), or a figure you type. |
| Antenna elevation angle | Angle of the ray above the local horizontal at each end, including curvature and refraction (k). |
| Antenna advice | From type and gain: beamwidths, pointing tolerances for 1 dB and 3 dB loss, gain lost at the path angle, and (for omnis) whether a different common gain would do better. |

### Antenna models

These are textbook approximations, not measured patterns. Use the manufacturer's pattern for final numbers.

| Type | Model |
| --- | --- |
| Half-wave dipole, quarter-wave whip | Exact dipole pattern, 2.15 dBi, 78° vertical beamwidth. |
| Omni collinear | Vertical beamwidth from McDonald's formula D = 101 / (θ − 0.0027 θ²), cosⁿ main lobe, −15 dB floor. Electrical downtilt can be set. |
| Yagi, patch, helix | Beamwidths from G ≈ 32400 / (θE θH); Yagi E plane taken as 0.8 × H plane. cosⁿ main lobe in each plane, −20 dB floor. |

## Not modelled

Ground reflection (two-ray) fading, rain, foliage loss other than as an opaque height, reflections near the antennas, ducting, and anything about the radio beyond sensitivity. The terrain data is about 30 m resolution in most places (finer in parts of England, the US and elsewhere) and some sources include tree canopy, so check grazing paths on the ground.

## Data and attribution

- Map tiles: © OpenStreetMap contributors, ODbL. The public tile server has a [usage policy](https://operations.osmfoundation.org/policies/tiles/); for heavy use point the app at your own tiles.
- Terrain: [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/), [source attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
- Obstructions: OpenStreetMap via the [Overpass API](https://overpass-api.de/).
- Magnetic model: World Magnetic Model 2025, NOAA NCEI and BGS, via [magvar](https://github.com/dpyeates/magvar) (MIT, vendored in `web/vendor/magvar`, bundled for the browser by `tools/bundle-magvar.mjs`).
- Map library: [Leaflet](https://leafletjs.com/) 1.9.4 (BSD-2-Clause, vendored in `web/vendor/leaflet`).

## Layout

| Path | What |
| --- | --- |
| `web/index.html`, `web/style.css` | The page. |
| `web/js/geo.js` | Distance, bearing, path sampling. |
| `web/js/rf.js` | Fresnel, free-space loss, knife edge, Bullington, path analysis, LoRa sensitivity, link budget. |
| `web/js/antenna.js` | Antenna types, beamwidths, patterns, aiming advice. |
| `web/js/elevation.js` | Terrarium tile sampler. |
| `web/js/osm.js` | Overpass query and clutter heights. |
| `web/js/profile.js` | Profile chart. |
| `web/js/app.js` | Map, form and results. |
| `tests/` | `node --test tests/*.test.js` |
| `nix/module.nix` | NixOS module. |
| `.github/workflows/pages.yml` | Tests and GitHub Pages deploy. |
| `tools/check-path.mjs`, `tools/fetch_tiles.py` | Run the same analysis from the command line on saved tiles (used to check the app against a real path). |

## Licence

GPL-3.0-or-later, see `LICENSE`. Vendored libraries keep their own licences.
