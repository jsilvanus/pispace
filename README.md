# pispace

**pispace** is the spatial engine and geometric digital-twin service for the Pi production ecosystem (`pigateway`, `pimatrix`, `picontrol`, `pitally`, `picontrol-mcp`).

It bridges **FreeD camera tracking telemetry** (physical Pan, Tilt, Roll, XYZ, and optical Zoom) and **2D video perception** (bounding boxes from `fffleet` / YOLOX) with the **3D coordinate system of the venue**, determining who is standing where in the church in real time.

---

## Architecture & Responsibilities

```
                               ┌─────────────────────────────────────────┐
                               │                 pispace                 │
                               │                                         │
┌───────────────────────────┐  │   ┌──────────────────────────────────┐  │
│         pigateway         │  │   │        Venue Spatial Model       │  │
│ • FreeD UDP 40000         │──┼──▶│   • Altar, Pulpit, Lectern, etc. │  │
│ • Perception Ingest       │  │   │   • Camera Extrinsics & Mounts   │  │
│ (GET /api/v1/events SSE)  │  │   └──────────────────────────────────┘  │
└───────────────────────────┘  │                     │                   │
                               │                     ▼                   │
                               │   ┌──────────────────────────────────┐  │
                               │   │      Spatial Engine (Math)       │  │
                               │   │   • Raycasting: (FreeD + 2D Bbox)│  │
                               │   │     ➔ 3D Venue Position (X,Y,Z)  │  │
                               │   │   • 3D Zone Verification         │  │
                               │   │   • Inverse PTZ Solver           │  │
                               │   └──────────────────────────────────┘  │
                               │                     │                   │
                               └─────────────────────┼───────────────────┘
                                                     │ HTTP REST & SSE (Port 3203)
                                                     ▼
               ┌─────────────────────┬─────────────────────┬─────────────────────┐
               ▼                     ▼                     ▼                     ▼
         [ picontrol ]         [ pimatrix ]           [ pitally ]        [ picontrol-mcp ]
         2D/3D Venue Map       Auto-Follow Crop       Spatial Tally      AI Agent Tools
```

---

## 1. Venue Coordinate System

Sanctuary landmarks are mapped in metric 3D coordinates $(X, Y, Z)$ centered at **Riihimäen Keskuskirkko**:

* **Origin $(0, 0, 0)$**: Sanctuary floor at the center of the communion rail curve.
* **$+X$**: Right / South across the nave (towards Lectern / Choir).
* **$-X$**: Left / North across the nave (towards Pulpit).
* **$+Y$**: Longitudinal depth forward towards the Altar wall.
* **$-Y$**: Longitudinal depth back towards the Organ balcony & entrance.
* **$+Z$**: Elevation height in meters above the nave floor ($Z=0$).

### Defined Spatial Zones

| Zone ID | Name | Floor Height | Elevation & Boundaries | Tags |
| :--- | :--- | :--- | :--- | :--- |
| `pulpit` | Saarnastuoli | $1.3\text{ m}$ | Elevated balcony on North wall ($X \in [-4.5, -2.6]$, $Y \in [-0.5, 1.8]$) | `speaker`, `sermon` |
| `lectern` | Lukupulpetti | $0.4\text{ m}$ | Right chancel stage ($X \in [1.8, 3.5]$, $Y \in [-0.5, 1.6]$) | `reader`, `readings` |
| `altar` | Alttari | $0.4\text{ m}$ | Main chancel table ($X \in [-2.8, 2.8]$, $Y \in [0.6, 5.2]$) | `liturgy`, `eucharist` |
| `communion_rail` | Alttarikaide | $0.4\text{ m}$ | Semicircular rail ($X \in [-3.2, 3.2]$, $Y \in [-0.8, 0.5]$) | `communion` |
| `choir` | Kuorotila | $0.4\text{ m}$ | Chancel South side ($X \in [3.2, 6.5]$, $Y \in [0.6, 4.5]$) | `music`, `choir` |
| `organ_loft` | Urkuparvi | $4.5\text{ m}$ | Rear organ gallery ($X \in [-6.0, 6.0]$, $Y \in [-20.0, -13.5]$) | `music`, `organist` |
| `nave` | Kirkkosali | $0.0\text{ m}$ | Main pew seating ($X \in [-7.0, 7.0]$, $Y \in [-14.0, -1.0]$) | `congregation` |

---

## 2. Camera Rig Extrinsics & Intrinsics

Configured for the church's two **AVer PTZ330** cameras:
* **`cam1`**: Mounted on side wall / chancel pillar at $(5.2, 1.5, 3.6)\text{ m}$ looking across at Pulpit and Altar (Base pan: $250^\circ$, tilt: $-12^\circ$).
* **`cam2`**: Mounted centrally on the rear organ balcony at $(0.0, -14.5, 5.0)\text{ m}$ looking down the nave aisle (Base pan: $0^\circ$, tilt: $-8^\circ$).
* **Intrinsics**: 1/2.8" Exmor CMOS sensor ($5.16 \times 2.90\text{ mm}$), 30x optical zoom ($f = 4.3\text{ mm} \sim 129\text{ mm}$, $\text{HFOV} = 67.0^\circ \sim 2.3^\circ$).

---

## 3. Core Algorithms

1. **Optical Raycasting**:
   $$\vec{d}_{\text{cam}} = \text{normalize}\left((u - 0.5) \cdot 2 \tan\left(\frac{\text{HFOV}}{2}\right), 1.0, (0.5 - v) \cdot 2 \tan\left(\frac{\text{VFOV}}{2}\right)\right)$$
   $$\vec{d}_{\text{world}} = \mathbf{R}_{\text{world}}(\text{Pan}, \text{Tilt}, \text{Roll}) \cdot \vec{d}_{\text{cam}}$$
2. **Floor / Stage Plane Intersection**:
   $$t = \frac{Z_{\text{stage}} - C_z}{d_z}, \quad \mathbf{P}_{\text{feet}} = \mathbf{C} + t \vec{d}_{\text{world}}$$
3. **Zone Verification**:
   Point-in-polygon containment test on the 2D horizontal boundary at the candidate stage elevation.
4. **Inverse PTZ Solver**:
   Given target $\mathbf{T} = (X_t, Y_t, Z_t)$ and desired shot type (`wide`, `medium`, `close_up`, `tight`), computes the required Pan, Tilt, and FreeD Zoom.

---

## 4. HTTP API (Port 3203)

- `GET /health`: Health check (`{ ok: true, service: "pispace" }`).
- `GET /api/v1/venue`: The whole venue model.
- `PUT /api/v1/venue`: Replace the venue model (used by `church-3d-mapper push`). Needs `Authorization: Bearer <PISPACE_EDIT_KEY>`; answers 403 while `PISPACE_EDIT_KEY` is unset. The new model lives in memory only: after a restart pispace reads `PISPACE_VENUE_FILE` again, so save the edited file there too.
- `GET /api/v1/venue/map.svg?level=<id>&layout=<id>&scale=<px per m>&zones=0`: Top-down map of walls, floors, furniture, stairs, exits, rooms, zones and cameras. `level` (an id from `levels`) fades everything not on that storey.
- `GET /api/v1/venue/layouts`: Object types, layouts and the active layout.
- `GET /api/v1/venue/furniture?layout=<id>`: Fixed furniture plus the movable objects of a layout (default: active).
- `POST /api/v1/venue/layout` `{ "layoutId": "christmas" }`: Switch the active layout (edit key).
- `PATCH /api/v1/venue/placements/:id` `{ "center": { "x": 1.5 }, "rotationDeg": 90 }`: Move one movable object of the active layout, e.g. the lectern during a service (edit key).
- `GET /api/v1/venue/topdown.svg?level=&layout=&scale=&live=0`: The plan with the live scene: camera view cones (red = on air), tracked people as blue dots, and the detection areas. `live=0` leaves out the scene.
- `GET /api/v1/venue/detection-areas` / `PUT /api/v1/venue/detection-areas` `{ "areas": [{ "id", "name", "polygon": [{x,y}...], "purpose"?, "color"? }] }`: Areas on the plan (lectern, speakers, candle lighter ...) that rules can refer to by id. PUT needs the edit key and writes `PISPACE_VENUE_FILE` when that is set.
- `GET /api/v1/privacy/focus?cameraId=cam1&zoneId=nave`: Distance from the camera to the congregation for a privacy blur: the aim point of the live optical axis when it is in the zone, else the zone centre. Also the nearest and farthest zone vertex. Mapping a distance to a lens focus value is calibration in picam.
- `GET /api/v1/scene`: Current live spatial scene (all cameras, 3D tracked subjects, active zones).
- `GET /api/v1/zones`: List all defined 3D venue zones with target centers.
- `GET /api/v1/zones/:zoneId`: Detailed polygon and parameters for a specific zone.
- `POST /api/v1/solve-ptz`: Computes required Pan/Tilt/Zoom to frame a zone or 3D coordinate:
  ```json
  {
    "cameraId": "cam1",
    "target": { "zoneId": "pulpit" },
    "shotType": "close_up"
  }
  ```
- `POST /api/v1/project`: Casts a 2D bounding box `[ymin, xmin, ymax, xmax]` to 3D world space.
- `POST /api/v1/freed`: Push FreeD telemetry directly.
- `POST /api/v1/perception`: Push 2D bounding box detections directly.
- `GET /api/v1/events`: Server-Sent Events (SSE) stream emitting `scene`, `subject-entered-zone`, `subject-left-zone` and `venue-updated`.
- `GET /live`: Live 3D view (see below). `GET /web/live-view.js` is the embeddable module, `GET /vendor/three/three.module.js` the three.js copy it loads.

**Angles.** Pan is clockwise seen from above: 0° looks along +Y (towards the altar), 90° along +X. Tilt is negative downwards. Camera `baseOrientation`, FreeD offsets and `solve-ptz` answers all use this, the same as church-3d-mapper. (Before 2026-11-10 the projection and the solver turned the other way, so a camera aimed in the mapper pointed mirrored in pispace.) `solve-ptz` returns `pan`/`tilt` relative to the camera's base orientation.

### Live 3D view

`/live` shows the venue (floors, walls, zones), every camera with its view pyramid (red = on air, yellow = selected) and every tracked person (a coloured figure per track, label with zone; people not seen for 5 s disappear). It reads `/api/v1/venue` once and then the `/api/v1/events` stream. Drag to turn, right-drag or Shift-drag to move, wheel to zoom.

**Click to aim:** click a camera, then a person or a spot on the floor (the click lands on the floor height there: chancel, gallery). pispace solves pan/tilt/zoom with `solve-ptz`, the view draws the line and emits an `aim` event. The view never moves a real camera; whatever embeds it decides what to do with the solution (picam has no absolute pan/tilt endpoint yet).

**Embedding in another program** (picontrol, church-3d-mapper, a kiosk page): the module has no build step and no framework.

```js
import { mountLiveView } from 'http://<pi>:3203/web/live-view.js';
const view = await mountLiveView(document.getElementById('box'), {
  baseUrl: 'http://<pi>:3203', // '' when served by pispace itself
  // THREE,                     // pass your own three.js namespace if the page already has one
  // aim: false,                // view only
});
view.on('aim', (s) => console.log(s.cameraId, s.pan, s.tilt, s.zoom, s.trackId));
view.on('select-subject', (subject) => {});
// view.selectCamera('cam1'); await view.aimAt({ x: 0, y: -5, z: 1.4 }); view.setScene(snapshot); view.destroy();
```

The same events are dispatched on the container as DOM events (`pispace:aim`, `pispace:scene`, `pispace:select-camera`, `pispace:select-subject`, `pispace:select-point`). Pure helpers (look direction, view pyramid corners, floor height under a point, track colours) are in `web/live-geometry.js`. A page on another origin needs `PISPACE_CORS_ORIGINS` (comma separated list of origins, or `*`); unset = same origin only.

---

### Venue file: map elements

Besides `zones`, `cameras`, `occluders`, `floors` and `walls`, a venue file can carry optional map elements (schema: `venues/venue-schema.json`): `levels` (storeys with an elevation), `furniture` (pews, tables, altar, pulpit, rail, organ, piano; a box or cylinder with `center` at its base, `size` and `rotationDeg` counter-clockwise from +X), `stairs` (polygon, `fromZ`, `toZ`), `exits` (doors and escape-route exits) and `rooms` (side rooms). Movable things (altar rail sections, lectern, chairs, a Christmas tree) are `objectTypes` (a reusable definition: kind, shape, size, colour) placed in named `layouts` (`placements`: `id`, `typeId`, `center`, `rotationDeg`). `activeLayout` picks the layout in use (default: the first). Switching layouts and moving placements over the API is live and in memory only, and each change is sent as a `venue-updated` event on `/api/v1/events`. Fixed furniture stays in `furniture`.

A site's real layout belongs in the site's own private repository and is loaded with `PISPACE_VENUE_FILE`; `venues/keskuskirkko.json` here is only a rough example. Meshes for that venue (a scan for `modelUrl`, mesh occluders) go in the same private place: pispace serves `GET /models/:filename` from `PISPACE_MODELS_DIR`, or from `models/` next to `PISPACE_VENUE_FILE` when that is unset, and falls back to this repository's `models/` for generic models.

---

## 5. CLI Usage (`pispace`)

```bash
# View live scene & 3D tracked people
pnpm exec pispace scene

# List venue zones
pnpm exec pispace zones

# Calculate PTZ command to frame the pulpit with a medium shot
pnpm exec pispace solve --camera cam1 --zone pulpit --shot medium

# Project a camera bounding box into 3D world coordinates
pnpm exec pispace project --camera cam1 --bbox 0.2,0.3,0.8,0.5 --stage 1.3
```

---

## 6. Development & Testing

```bash
# Install dependencies
pnpm install

# Run unit & integration tests
pnpm test

# Build TypeScript to dist/
pnpm run build

# Start daemon
pnpm start
```

---

## Pi Ecosystem Integration & Status Updates

This project is an integral component of the [Pi Production Ecosystem](file:///d:/piecosystem).

> [!IMPORTANT]
> Any changes to this repository's architectural role, API routes, communication protocols, exposed ports, dependencies, or runtime status **must be documented in the central `piecosystem` coordination repository** (`docs/projects-catalog.md` and `docs/inter-service-matrix.md`).
> Always verify cross-system health with `npm run status` in `D:\piecosystem`.

---

## Deploying on a Pi

`deploy/pispace.service` is a user systemd unit (same layout as pigateway: `~/apps/pispace`, Node in `~/.local/node`), `deploy/pispace.env.example` the env template.

```bash
cd ~/apps/pispace && git pull && pnpm install --frozen-lockfile && pnpm build
mkdir -p ~/.config/systemd/user && cp deploy/pispace.service ~/.config/systemd/user/
cp -n deploy/pispace.env.example .env   # then set the venue paths and PISPACE_EDIT_KEY
systemctl --user daemon-reload && systemctl --user enable --now pispace
curl http://127.0.0.1:3203/health
```

The site's venue file and scan come from the private site repository (`PISPACE_VENUE_FILE`, `PISPACE_MODELS_DIR`); never copy them into this repo. Deploy from `main` only.

## Access levels

Shared contract: piecosystem `docs/access-levels.md`. Five levels: view, content-creation, operate, setup, admin.

- `PISPACE_KEY_<LEVEL>` holds one key per level. `PISPACE_ACCESS_ENFORCE`: `off` (default, unchanged), `log`, `on`.
- Venue layout edits are setup, detection areas and solver calls are operate, and replacing the whole venue (`PUT /api/v1/venue`) is admin.
- In `on` mode the venue edit key (`PISPACE_EDIT_KEY`) steps aside for the admin key. Health, the live page and static assets stay open. CORS preflights are not refused.
