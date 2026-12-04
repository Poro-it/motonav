# MotoNav

A motorcycle route planner and navigator that runs in the phone's browser.
It plans rides by curves, views and fuel range, speaks the turns, and keeps a
planned ride on the phone so it works with no signal.

The service runs at [motonav.app](https://motonav.app), with maps of Finland,
Estonia, Latvia and Lithuania, and is made and run by Poro-IT OÜ, Tallinn.
[Who builds it and why](https://motonav.app/founder).

## What is in here

| Folder | What |
|---|---|
| `app/` | The web app and the public site: Next.js, React, MapLibre, Postgres. |
| `routing/` | The road scoring and the GraphHopper setup: scripts that tag an OpenStreetMap extract with road numbers and scenery, and the motorcycle routing model. |
| `infra/` | Scripts for the development services and for the server. |

## Run it on your own machine

You need a current Node, Java for GraphHopper, Python 3 with `osmium`, `numpy`
and `shapely`, and Podman or Docker if you want sign-in.

1. **Routing.** Download a country extract from
   [Geofabrik](https://download.geofabrik.de/), run it through
   `routing/tag_road_numbers.py` and then `routing/score_scenery.py`, put the
   GraphHopper web jar in the data folder, and start it with
   `routing/run.sh estonia-scored.osm.pbf 3g`. The header of each script says
   what it expects.
2. **The app.**

   ```
   cd app
   npm install
   echo GRAPHHOPPER_URL=http://localhost:8989 > .env.local
   npm run dev
   ```

   It answers at http://localhost:3300. With no database configured there is
   no sign-in: you are the one local rider and saved routes go to files.
3. **Sign-in (optional).** `infra/dev/up.sh` starts Keycloak and Postgres in
   one pod, and `app/scripts/keycloak-setup.mjs` makes the realm. The settings
   are the environment variables read in `app/lib/oidc.ts`, `app/lib/db.ts`
   and `app/lib/session.ts`.

## Helping

Bugs and wishes are welcome as issues, and code as pull requests: see
[CONTRIBUTING.md](CONTRIBUTING.md). Riders can also use the Feedback button
in the app.

## Licence

MotoNav is free software under the
[GNU Affero General Public License, version 3](LICENSE) or later.
Copyright © 2026 Poro-IT OÜ. You may run, study, change and share it; if you
run a changed version as a service for others, you must offer them its source.

The name MotoNav and the site motonav.app belong to Poro-IT OÜ: a copy you run
yourself needs its own name.

Map data is © OpenStreetMap contributors (ODbL). Routes are calculated with
GraphHopper (Apache 2.0) and the map is drawn with MapLibre and OpenFreeMap.
The photographs on the public site are by Vyacheslav Argenberg, CC BY 4.0.
