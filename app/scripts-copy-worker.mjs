// MapLibre 6 loads its worker as a separate module file. The bundler does not
// serve it, so it is copied into public/ after every install.
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('public/maplibre', { recursive: true });
for (const f of ['maplibre-gl-worker.mjs', 'maplibre-gl-shared.mjs'])
  cpSync(`node_modules/maplibre-gl/dist/${f}`, `public/maplibre/${f}`);
