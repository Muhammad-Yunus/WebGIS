<div align="center">

# Web GIS Workstation

**Browser-Native Geospatial Raster Analytics, WebGL2 Spectral Processing & Node-Based GeoAI Pipeline Studio**

[![React](https://img.shields.io/badge/React-19-141417?style=for-the-badge&logo=react&logoColor=D4FC34)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-141417?style=for-the-badge&logo=typescript&logoColor=D4FC34)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8-141417?style=for-the-badge&logo=vite&logoColor=D4FC34)](https://vite.dev/)
[![MapLibre GL](https://img.shields.io/badge/MapLibre_GL-WebGL2-141417?style=for-the-badge&logo=maplibre&logoColor=D4FC34)](https://maplibre.org/)
[![Deck.gl](https://img.shields.io/badge/Deck.gl-v9-141417?style=for-the-badge&logo=webgl&logoColor=D4FC34)](https://deck.gl/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Persistence-141417?style=for-the-badge&logo=postgresql&logoColor=D4FC34)](https://www.postgresql.org/)
[![RustFS S3](https://img.shields.io/badge/RustFS-S3_Object_Storage-141417?style=for-the-badge&logo=amazons3&logoColor=D4FC34)](https://rustfs.com/)

[Overview](#overview) • [Screenshots](#screenshots) • [Project Structure](#project-structure) • [System Architecture](#system-architecture) • [Tech Stack](#tech-stack) • [How to Build](#how-to-build) • [How to Deploy](#how-to-deploy)

</div>

---

## Overview

**Web GIS Workstation** is a full-stack geospatial analysis platform combining a browser-native WebGL2 raster engine with a Node/Express backend backed by PostgreSQL and S3-compatible RustFS object storage. Users can query live public Cloud-Optimized GeoTIFF (COG) catalogs (**Sentinel-2 L2A** via Element84 Earth Search STAC and **OpenAerialMap UAV** orthomosaics), crop strictly to a drawn Region of Interest (ROI) via HTTP Range Requests, run GPU-accelerated spectral indices (**NDVI**, **NDWI**, **CLAHE**) and vector inference pipelines, and manage large GeoTIFF uploads with multipart S3 streaming.

### Key Capabilities

- **Interactive Map (`MapLibre GL` + `Deck.gl`)**: Multi-layer raster compositing, swipe split-screen comparison, ROI polygon drawing, Turf.js distance/area measurements, and vector detection inspection with HITL verification.
- **Browser-Native GeoTIFF & WebGL2 Engine (`geotiff.js` + GLSL ES 3.00)**: Client-side multi-band raster decoding up to 2048 px lossless PNG, real-time NDVI/NDWI/NIR-ratio band math, local contrast enhancement (CLAHE), and spectral anomaly detection.
- **Public GIS Data Hub & COG ROI Cropping**: Live STAC & OpenAerialMap catalog search, real-time NDJSON progress streaming (`8 MB` S3 multipart chunks), and server-side HTTP Range Request COG cropping (`WGS84 ↔ UTM / Web Mercator`) directly to ROI bounds.
- **Workflow Studio (Node-Based DAG)**: Visual node graph built with `@xyflow/react` and Dagre auto-layout to chain scene ingestion, ROI clipping, spectral math, filtering, and persistence sinks.
- **Resource Manager & Multipart S3 Uploader**: Chunked/resumable GeoTIFF, ONNX/model, and vector asset ingestion to RustFS S3, live host CPU/RAM telemetry, and scene/worker job monitoring.

---

## Screenshots

### Interactive Map & ROI Spectral Workspace

<p align="center">
  <img src="docs/interactive-map.png" alt="Web GIS Interactive Map Workspace" width="100%" />
</p>

### Map Viewer — WebGL2 NDVI Processing & Split-Screen Compare Slide

<p align="center">
  <img src="docs/map-ndvi-swipe.jpg" alt="Map Viewer RGB vs NDVI WebGL2 Swipe Compare" width="100%" />
</p>

### Workflow Studio — Node-Based Spectral & GeoAI Pipeline

<p align="center">
  <img src="docs/workflow-studio.jpg" alt="Workflow Studio Node-Based Pipeline" width="100%" />
</p>

### Public GIS Data Sources (STAC & OpenAerialMap COG ROI Crop)

<p align="center">
  <img src="docs/gis-data-sources.png" alt="Public GIS Data Sources COG ROI Cropping Modal" width="100%" />
</p>

---

## Project Structure

```text
web-gis/
├── docs/                                # Documentation assets & application screenshots
│   ├── interactive-map.png              # Interactive Map & ROI workspace screenshot
│   ├── map-ndvi-swipe.jpg               # Map Viewer RGB vs NDVI WebGL2 compare slide screenshot
│   ├── workflow-studio.jpg              # Workflow Studio node-based DAG pipeline screenshot
│   └── gis-data-sources.png             # STAC & OpenAerialMap COG ROI Crop modal screenshot
├── server/                              # Express API, Auth, DB, RustFS S3 & COG Crop engine
│   ├── auth.ts                          # scrypt password hashing & HMAC-SHA256 bearer sessions
│   ├── db.ts                            # PostgreSQL pool & schema initialization (with local fallback)
│   ├── gisCrop.ts                       # HTTP Range Request COG ROI cropper & UTM/Mercator geodesy
│   ├── repo.ts                          # Typed relational repositories (users, scenes, ROIs, jobs)
│   ├── rustfs.ts                        # S3-compatible RustFS client (multipart & presigned URLs)
│   └── routes/
│       ├── auth.ts                      # /api/auth/* (bootstrap, register, login, logout, me)
│       ├── gis.ts                       # /api/gis/* (STAC/OAM search, COG proxy, NDJSON crop/stream)
│       ├── uploads.ts                   # /api/uploads/* (chunked multipart S3 upload lifecycle)
│       └── workspace.ts                 # /api/* (projects, scenes, ROIs, detections, pipelines, telemetry)
├── src/                                 # React 19 + TypeScript SPA
│   ├── api/
│   │   └── client.ts                    # Authenticated fetch wrapper & error normalization
│   ├── components/
│   │   ├── auth/AuthScreen.tsx          # Workspace sign-in, registration & admin bootstrap UI
│   │   ├── map/                         # InteractiveMapPage, MapViewport, Sidebars & AttributeTable
│   │   ├── resources/                   # ResourceManagerPage & GisDataHubModal (STAC / OAM)
│   │   ├── shell/                       # TopHeader, LeftIconRail & GlobalOverlays
│   │   └── studio/                      # WorkflowStudioPage, GisCustomNode & NodeLibrarySidebar
│   ├── engine/
│   │   ├── realRasterEngine.ts          # Client-side geotiff.js decoder & spectral anomaly detector
│   │   └── webglSpectral.ts             # GLSL ES 3.00 WebGL2 shaders (NDVI, NDWI, CLAHE, NIR)
│   ├── services/
│   │   └── hybridAdapter.ts             # Frontend-to-backend workspace sync, NDJSON stream & DAG runner
│   ├── stores/                          # Zustand state stores (connection, map, resource, workflow)
│   ├── types/
│   │   └── geospatial.ts                # Core domain models, GeoJSON types & port/node schemas
│   ├── App.tsx                          # Root shell, route sync, theme controller & telemetry polling
│   ├── index.css                        # Tailwind CSS v4 design tokens (dark & light themes)
│   └── main.tsx                         # React entry point
├── server.ts                            # Unified Express + Vite (dev) / static dist (prod) entrypoint
├── vite.config.ts                       # Vite 8 + React + Tailwind v4 configuration
├── tsconfig.json                        # TypeScript compiler configuration
├── package.json                         # Scripts and dependencies
├── metadata.json                        # App metadata & capabilities
└── .env.example                         # Environment variable template
```

---

## System Architecture

```text
+-----------------------------------------------------------------------------------+
|                        CLIENT BROWSER (React 19 + TypeScript)                     |
|                                                                                   |
|  +-----------------------+  +-----------------------+  +-----------------------+  |
|  |   Interactive Map     |  |    Workflow Studio    |  |   Resource Manager    |  |
|  | MapLibre GL + Deck.gl |  |  @xyflow/react + DAG  |  | Multipart S3 + Hub UI |  |
|  +-----------+-----------+  +-----------+-----------+  +-----------+-----------+  |
|              |                          |                          |              |
|  +-----------v--------------------------v--------------------------v-----------+  |
|  |                  Zustand Stores & Hybrid Adapter (NDJSON Stream)            |  |
|  +-----------+-----------------------------------------------------+-----------+  |
|              |                                                     |              |
|  +-----------v-----------+                                         |              |
|  | Browser Raster Engine |  geotiff.js + GLSL ES 3.00 WebGL2       |              |
|  | (NDVI / NDWI / CLAHE) |  Lossless PNG canvas + Turf.js geometry |              |
|  +-----------+-----------+                                         |              |
+--------------|-----------------------------------------------------|--------------+
               | HTTP / Bearer Token / Range Requests / NDJSON       |
+--------------v-----------------------------------------------------v--------------+
|                        NODE.JS + EXPRESS SERVER (server.ts)                       |
|                                                                                   |
|  +----------------+  +------------------+  +------------------+  +-------------+  |
|  |  /api/auth/*   |  |  /api/gis/*      |  | /api/uploads/*   |  | /api/*      |  |
|  | scrypt + HMAC  |  | STAC/OAM Search  |  | S3 Multipart     |  | Workspace & |  |
|  | Bearer Session |  | COG ROI Cropper  |  | Part Checksums   |  | Telemetry   |  |
|  +-------+--------+  +--------+---------+  +--------+---------+  +------+------+  |
|          |                    |                     |                   |         |
+----------|--------------------|---------------------|-------------------|---------+
           |                    |                     |                   |
   +-------v--------------------v----+        +-------v-------------------v-------+
   |          PostgreSQL             |        |            RustFS S3              |
   | Users, Sessions, Scenes, ROIs,  |        |   Cropped/Uploaded GeoTIFFs (.tif) |
   | Detections, Pipelines & Logs    |        |   Models & Multipart Object Store |
   +---------------------------------+        +-----------------------------------+
                                |
                    +-----------v-----------+
                    |  External GIS APIs    |
                    |  • Element84 STAC v1  |
                    |  • OpenAerialMap Meta |
                    |  • Overpass OSM API   |
                    +-----------------------+
```

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend Framework** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Zustand 5, Lucide Icons, Motion |
| **Geospatial & Rendering** | MapLibre GL 6, Deck.gl 9 (`@deck.gl/mapbox`, `layers`, `geo-layers`), Turf.js 7, `geotiff` 3.0, WebGL2 (GLSL ES 3.00) |
| **Workflow DAG Editor** | `@xyflow/react` 13, Dagre 0.8 |
| **Backend & API** | Node.js, Express 4, `tsx`, `geotiff` (HTTP Range Request COG cropping) |
| **Database & Storage** | PostgreSQL (`pg` 8) with local JSON fallback, RustFS S3 (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) |
| **Security & Auth** | `crypto.scrypt` password hashing, HMAC-SHA256 bearer session tokens, SSRF-validated external GIS proxy |

---

## How to Build

### 1. Prerequisites

- **Node.js** `>= 20.x` (LTS recommended; native TypeScript execution in `server.ts` or via `tsx`)
- **npm** (or **bun**)
- **PostgreSQL** `>= 14` (optional for local dev — falls back to `.webgis-data/` if unconfigured)
- **RustFS / S3-compatible object storage** (optional for local dev — falls back to `.webgis-storage/` if unconfigured)

### 2. Configure Environment Variables

Copy the template and set your credentials:

```bash
cp .env.example .env
```

Key variables in `.env`:

| Variable | Description |
| :--- | :--- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL` | PostgreSQL connection parameters |
| `RUSTFS_ENDPOINT`, `RUSTFS_REGION`, `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`, `RUSTFS_BUCKET` | RustFS S3-compatible storage credentials |
| `SESSION_SECRET` | HMAC signing secret for bearer tokens |
| `ADMIN_BOOTSTRAP_PASSCODE` | Optional passcode for bootstrapping the first admin account |
| `GEMINI_API_KEY` | Optional Gemini API key for server-side integrations |

### 3. Install Dependencies

```bash
npm install
```

### 4. Run in Development

Starts the Express backend with Vite middleware mounted on port `3000`:

```bash
npm run dev
```

### 5. Typecheck & Production Build

Validate TypeScript types and bundle the React frontend into `dist/`:

```bash
npm run lint
npm run build
```

---

## How to Deploy

### Option A: Single-Service Node.js Deployment (Recommended)

In production, `server.ts` serves both the `/api/*` backend routes and the compiled Vite SPA from `dist/` on a single port (`PORT`, defaulting to `3000`).

1. Build the frontend bundle:
   ```bash
   npm ci
   npm run build
   ```
2. Set environment variables (`NODE_ENV=production`, `PORT=3000`, `SESSION_SECRET`, PostgreSQL `DB_*`, and RustFS `RUSTFS_*`).
3. Start the production server (Node 22.6+ supports running `.ts` natively, or run via `npx tsx server.ts`):
   ```bash
   NODE_ENV=production npm start
   ```

### Option B: Docker / Cloud Run / Container Platforms

```dockerfile
FROM node:22-alpine

WORKDIR /app
COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["npx", "tsx", "server.ts"]
```

### Production Checklist

- Set a strong random `SESSION_SECRET` in production instead of relying on ephemeral startup secrets.
- Provision **PostgreSQL** (`DB_SSL=true` for managed cloud databases such as Supabase, RDS, or Cloud SQL) — tables are initialized automatically on first boot via `initDatabase()`.
- Provision a **RustFS** or S3-compatible bucket (`RUSTFS_FORCE_PATH_STYLE=true` for self-hosted RustFS/MinIO) so uploaded and ROI-cropped GeoTIFFs persist outside ephemeral container storage.
- If deploying behind Nginx or a reverse proxy, disable response buffering on `/api/gis/import-stream` so live NDJSON import progress streams cleanly (`proxy_buffering off;`).
