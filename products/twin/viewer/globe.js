import { WORLD_POLYGONS, createCloudTextureCanvas, createEarthTextureCanvas } from "./earth-data.js";

const R_E_KM = 6378.137;

function visibilityRadiusKm(altKm, minElevDeg) {
  const el = (minElevDeg * Math.PI) / 180;
  const sinRho = (R_E_KM / (R_E_KM + altKm)) * Math.cos(el);
  const rho = Math.asin(Math.max(-1, Math.min(1, sinRho)));
  const central = Math.PI / 2 - el - rho;
  return R_E_KM * Math.max(0, central);
}

function visibilityRingDegrees(latDeg, lonDeg, radiusKm, stepDeg = 5) {
  const lat1 = (latDeg * Math.PI) / 180;
  const lon1 = (lonDeg * Math.PI) / 180;
  const ang = radiusKm / R_E_KM;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAng = Math.sin(ang);
  const cosAng = Math.cos(ang);
  const coords = [];
  for (let azDeg = 0; azDeg <= 360; azDeg += stepDeg) {
    const brng = (azDeg * Math.PI) / 180;
    const lat2 = Math.asin(
      Math.max(-1, Math.min(1, sinLat1 * cosAng + cosLat1 * sinAng * Math.cos(brng)))
    );
    const lon2 =
      lon1 + Math.atan2(Math.sin(brng) * sinAng * cosLat1, cosAng - sinLat1 * Math.sin(lat2));
    coords.push((lon2 * 180) / Math.PI, (lat2 * 180) / Math.PI, 1500);
  }
  return coords;
}

function circularMeanLonLat(positions) {
  if (!positions.length) return null;
  let sinSum = 0;
  let cosSum = 0;
  let latSum = 0;
  for (const p of positions) {
    const rad = (p.lon_deg * Math.PI) / 180;
    sinSum += Math.sin(rad);
    cosSum += Math.cos(rad);
    latSum += p.lat_deg;
  }
  return {
    lonDeg: (Math.atan2(sinSum, cosSum) * 180) / Math.PI,
    latDeg: latSum / positions.length,
  };
}

function wrapLon(lon) {
  let x = ((lon + 180) % 360 + 360) % 360 - 180;
  return x;
}

function interpolateSatAt(timeline, satId, t_s) {
  if (!timeline || !timeline.length) return null;
  if (t_s <= timeline[0].t_s) return timeline[0].sats[satId] || null;
  const last = timeline[timeline.length - 1];
  if (t_s >= last.t_s) return last.sats[satId] || null;
  let lo = 0;
  let hi = timeline.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].t_s <= t_s) lo = mid;
    else hi = mid;
  }
  const f0 = timeline[lo];
  const f1 = timeline[hi];
  const s0 = f0.sats[satId];
  const s1 = f1.sats[satId];
  if (!s0 || !s1) return s0 || s1 || null;
  const alpha = Math.max(0, Math.min(1, (t_s - f0.t_s) / Math.max(1e-6, f1.t_s - f0.t_s)));
  let dLon = s1.lon_deg - s0.lon_deg;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  return {
    ...s0,
    lat_deg: s0.lat_deg + (s1.lat_deg - s0.lat_deg) * alpha,
    lon_deg: wrapLon(s0.lon_deg + dLon * alpha),
    alt_km: s0.alt_km + (s1.alt_km - s0.alt_km) * alpha,
    mode: alpha < 0.5 ? s0.mode : s1.mode,
    seu_active: alpha < 0.5 ? s0.seu_active : s1.seu_active,
  };
}

function canUseWebGL() {
  try {
    const probe = document.createElement("canvas");
    const gl =
      probe.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      probe.getContext("webgl", { failIfMajorPerformanceCaveat: false }) ||
      probe.getContext("experimental-webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

export class GlobeController {
  constructor(container, { onSelectSatellite, onRendererReady } = {}) {
    this.container = container;
    this.onSelectSatellite = onSelectSatellite || (() => {});
    this.onRendererReady = onRendererReady || (() => {});
    this.mode = "init";
    this.viewer = null;
    this.cesium = null;
    this.bundle = null;
    this.t_s = 0;
    this.cloudsVisible = true;
    this.selectedSatId = null;
    this.viewMode = "2d";
    this.viewCenterLon = 103.8;
    this.viewCenterLat = 1.35;
    this.viewZoom = 1.0;
    this.canvas = null;
    this.ctx = null;
    this.earthCanvas = createEarthTextureCanvas(2048, 1024);
    this.cloudCanvas = null;
    this.cloudBucket = -1;
    this.satScreenPts = [];
    this.dragState = null;
    this.czmlSource = null;
    this.extraEntities = [];
    this.cloudLayer = null;
    this.cloudLayerBucket = -1;
    this.readyPromise = this._init();
  }

  async _init() {
    if (window.Cesium && canUseWebGL()) {
      try {
        await this._initCesium();
        this.mode = "cesium";
        this.viewMode = "3d";
        window.__SOVRELT_RENDERER__ = "cesium";
        this.onRendererReady("cesium", this.viewMode);
        return;
      } catch (err) {
        console.warn("Cesium WebGL init fell back to tactical canvas:", err);
        this.container.innerHTML = "";
        this.viewer = null;
      }
    }
    this._initCanvasFallback();
    this.mode = "canvas-fallback";
    this.viewMode = "2d";
    window.__SOVRELT_RENDERER__ = "canvas-fallback";
    this.onRendererReady("canvas-fallback", this.viewMode);
  }

  async _initCesium() {
    const Cesium = window.Cesium;
    // Suppress Cesium Ion authentication and default remote asset requests.
    Cesium.Ion.defaultAccessToken = "";

    const viewer = new Cesium.Viewer(this.container, {
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      shouldAnimate: false,
      baseLayer: false,
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      skyBox: false,
      skyAtmosphere: false,
      contextOptions: {
        webgl: { alpha: false, antialias: true },
      },
    });

    viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#0B0F17");
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#0B0F17");
    viewer.scene.globe.showGroundAtmosphere = false;
    viewer.scene.globe.enableLighting = false;

    const earthDataUrl = this.earthCanvas.toDataURL("image/png");
    const imageryProvider = Cesium.SingleTileImageryProvider.fromUrl
      ? await Cesium.SingleTileImageryProvider.fromUrl(earthDataUrl, {
          rectangle: Cesium.Rectangle.MAX_VALUE,
        })
      : new Cesium.SingleTileImageryProvider({
          url: earthDataUrl,
          rectangle: Cesium.Rectangle.MAX_VALUE,
          tileWidth: this.earthCanvas.width,
          tileHeight: this.earthCanvas.height,
        });
    viewer.imageryLayers.addImageryProvider(imageryProvider);

    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((click) => {
      const picked = viewer.scene.pick(click.position);
      if (picked && picked.id && this.bundle) {
        const sid = picked.id.id;
        if (this.bundle.sat_specs.some((s) => s.sat_id === sid)) {
          this.selectedSatId = sid;
          this.onSelectSatellite(sid);
        }
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    this.cesium = Cesium;
    this.viewer = viewer;
    this.setViewPreset("equatorial", { instant: true });
  }

  _initCanvasFallback() {
    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.cursor = "grab";
    this.container.appendChild(canvas);
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");

    canvas.addEventListener("pointerdown", (e) => {
      this.dragState = {
        x: e.clientX,
        y: e.clientY,
        lon: this.viewCenterLon,
        lat: this.viewCenterLat,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.dragState) return;
      const dx = e.clientX - this.dragState.x;
      const dy = e.clientY - this.dragState.y;
      if (Math.hypot(dx, dy) > 4) this.dragState.moved = true;
      const scale = this.viewMode === "3d" ? 0.35 / this.viewZoom : 0.28 / this.viewZoom;
      this.viewCenterLon = wrapLon(this.dragState.lon - dx * scale);
      this.viewCenterLat = Math.max(-65, Math.min(65, this.dragState.lat + dy * scale));
      this._renderCanvas();
    });

    canvas.addEventListener("pointerup", (e) => {
      const ds = this.dragState;
      this.dragState = null;
      canvas.style.cursor = "grab";
      if (ds && !ds.moved) {
        const rect = canvas.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        let hit = null;
        let bestDist = 18;
        for (const item of this.satScreenPts) {
          const d = Math.hypot(item.x - px, item.y - py);
          if (d < bestDist) {
            bestDist = d;
            hit = item.satId;
          }
        }
        if (hit) {
          this.selectedSatId = hit;
          this.onSelectSatellite(hit);
          this._renderCanvas();
        }
      }
    });

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        this.viewZoom = Math.max(0.85, Math.min(6.0, this.viewZoom * factor));
        this._renderCanvas();
      },
      { passive: false }
    );

    this.resize();
  }

  resize() {
    if (this.mode === "cesium" && this.viewer) {
      this.viewer.resize();
      return;
    }
    if (!this.canvas) return;
    const rect = this.container.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }
    this._renderCanvas();
  }

  async loadBundle(bundle) {
    await this.readyPromise;
    this.bundle = bundle;
    this.cloudBucket = -1;
    this.cloudLayerBucket = -1;
    this.cloudCanvas = createCloudTextureCanvas(bundle.cloud_grid, 0);

    if (this.mode === "cesium" && this.viewer) {
      await this._loadBundleCesium(bundle);
    } else {
      this._renderCanvas();
    }
  }

  async _loadBundleCesium(bundle) {
    const Cesium = this.cesium;
    const viewer = this.viewer;

    if (this.czmlSource) {
      viewer.dataSources.remove(this.czmlSource, true);
      this.czmlSource = null;
    }
    for (const ent of this.extraEntities) {
      viewer.entities.remove(ent);
    }
    this.extraEntities = [];

    const ds = await Cesium.CzmlDataSource.load(bundle.czml);
    await viewer.dataSources.add(ds);
    this.czmlSource = ds;

    const satLabelStyles = {
      "SAR-1": { offset: [12, -18], hOrigin: Cesium.HorizontalOrigin.LEFT },
      "RF-2": { offset: [12, 18], hOrigin: Cesium.HorizontalOrigin.LEFT },
      "OPT-1": { offset: [0, -34], hOrigin: Cesium.HorizontalOrigin.CENTER },
      "OPT-2": { offset: [-10, 18], hOrigin: Cesium.HorizontalOrigin.RIGHT },
      "OPT-3": { offset: [-14, -14], hOrigin: Cesium.HorizontalOrigin.RIGHT },
    };
    const fallbackOffsets = [
      [12, -18],
      [12, 18],
      [0, -34],
      [-10, 18],
      [-14, -14],
    ];
    (bundle.sat_specs || []).forEach((spec, idx) => {
      const ent = ds.entities.getById(spec.sat_id);
      if (!ent || !ent.label) return;
      const style = satLabelStyles[spec.sat_id];
      const [ox, oy] = style ? style.offset : fallbackOffsets[idx % fallbackOffsets.length];
      ent.label.pixelOffset = new Cesium.Cartesian2(ox, oy);
      ent.label.scale = 0.55;
      ent.label.font = '700 20px "JetBrains Mono", ui-monospace, monospace';
      ent.label.horizontalOrigin = style
        ? style.hOrigin
        : ox < 0
          ? Cesium.HorizontalOrigin.RIGHT
          : ox > 0
            ? Cesium.HorizontalOrigin.LEFT
            : Cesium.HorizontalOrigin.CENTER;
      ent.label.verticalOrigin = Cesium.VerticalOrigin.CENTER;
      ent.label.showBackground = true;
      ent.label.backgroundColor = Cesium.Color.fromCssColorString("#0B0F17").withAlpha(0.8);
      ent.label.backgroundPadding = new Cesium.Cartesian2(5, 3);
    });

    await this._updateCesiumCloudLayer(0);

    for (const gs of bundle.ground_stations || []) {
      const rKm = visibilityRadiusKm(550, gs.min_elevation_deg || 10);
      const rMeters = rKm * 1000;
      this.extraEntities.push(
        viewer.entities.add({
          id: `gs-${gs.station_id}`,
          position: Cesium.Cartesian3.fromDegrees(gs.lon_deg, gs.lat_deg, 2000),
          point: {
            pixelSize: 9,
            color: Cesium.Color.fromCssColorString("#38BDF8"),
            outlineColor: Cesium.Color.fromCssColorString("#0B0F17"),
            outlineWidth: 2,
          },
          label: {
            text: gs.station_id,
            font: '700 11px "JetBrains Mono", ui-monospace, monospace',
            fillColor: Cesium.Color.fromCssColorString("#38BDF8"),
            pixelOffset: new Cesium.Cartesian2(12, 12),
            horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
            verticalOrigin: Cesium.VerticalOrigin.CENTER,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#0B0F17").withAlpha(0.84),
            backgroundPadding: new Cesium.Cartesian2(4, 2),
          },
          ellipse: {
            semiMajorAxis: rMeters,
            semiMinorAxis: rMeters,
            height: 0,
            material: Cesium.Color.fromCssColorString("#06B6D4").withAlpha(0.07),
            outline: false,
          },
        })
      );
      this.extraEntities.push(
        viewer.entities.add({
          id: `gs-ring-${gs.station_id}`,
          polyline: {
            positions: Cesium.Cartesian3.fromDegreesArrayHeights(
              visibilityRingDegrees(gs.lat_deg, gs.lon_deg, rKm, 5)
            ),
            width: 1.5,
            material: new Cesium.PolylineDashMaterialProperty({
              color: Cesium.Color.fromCssColorString("#06B6D4").withAlpha(0.85),
              dashLength: 12,
            }),
          },
        })
      );
    }

    for (const ev of bundle.events || []) {
      const colorHex =
        ev.status === "CAPTURED" ? "#10B981" : ev.status === "DETECTED" ? "#F59E0B" : "#475569";
      this.extraEntities.push(
        viewer.entities.add({
          id: `evt-${ev.event_id}`,
          position: Cesium.Cartesian3.fromDegrees(ev.lon_deg, ev.lat_deg, 2000),
          point: {
            pixelSize: ev.status === "CAPTURED" ? 7 : ev.status === "DETECTED" ? 6 : 3.5,
            color: Cesium.Color.fromCssColorString(colorHex),
            outlineColor: Cesium.Color.fromCssColorString("#0B0F17"),
            outlineWidth: 1,
          },
        })
      );
    }

    this._syncCesiumCues(this.t_s);
  }

  async _updateCesiumCloudLayer(bucket) {
    if (!this.bundle || !this.bundle.cloud_grid || !this.viewer) return;
    if (this.cloudLayerBucket === bucket && this.cloudLayer) {
      this.cloudLayer.show = this.cloudsVisible;
      return;
    }
    this.cloudLayerBucket = bucket;
    const cg = this.bundle.cloud_grid;
    const driftDeg = (cg.drift_deg_per_s || 0) * (bucket * 1200);
    const canvas = createCloudTextureCanvas(cg, driftDeg);
    if (!canvas) return;
    const Cesium = this.cesium;
    const url = canvas.toDataURL("image/png");
    const rect = Cesium.Rectangle.fromDegrees(cg.lon_min, cg.lat_min, cg.lon_max, cg.lat_max);
    const provider = Cesium.SingleTileImageryProvider.fromUrl
      ? await Cesium.SingleTileImageryProvider.fromUrl(url, { rectangle: rect })
      : new Cesium.SingleTileImageryProvider({
          url,
          rectangle: rect,
          tileWidth: canvas.width,
          tileHeight: canvas.height,
        });
    if (this.cloudLayer) {
      this.viewer.imageryLayers.remove(this.cloudLayer, true);
    }
    this.cloudLayer = this.viewer.imageryLayers.addImageryProvider(provider);
    this.cloudLayer.show = this.cloudsVisible;
  }

  _syncCesiumCues(t_s) {
    if (!this.viewer || !this.bundle) return;
    const Cesium = this.cesium;
    this.extraEntities = this.extraEntities.filter((ent) => {
      if (String(ent.id).startsWith("cue-arc-")) {
        this.viewer.entities.remove(ent);
        return false;
      }
      return true;
    });
    const activeCues = (this.bundle.cues || []).filter((c) => t_s >= c.t_s - 60 && t_s <= c.t_s + 240);
    for (const cue of activeCues) {
      const src = interpolateSatAt(this.bundle.timeline, cue.source_sat_id, t_s);
      if (!src) continue;
      if (cue.delivered_via === "ISL" && cue.target_sat_ids.length) {
        for (const dstId of cue.target_sat_ids) {
          const dst = interpolateSatAt(this.bundle.timeline, dstId, t_s);
          if (!dst) continue;
          this.extraEntities.push(
            this.viewer.entities.add({
              id: `cue-arc-${cue.cue_id}-${dstId}`,
              polyline: {
                positions: Cesium.Cartesian3.fromDegreesArrayHeights([
                  src.lon_deg,
                  src.lat_deg,
                  src.alt_km * 1000,
                  dst.lon_deg,
                  dst.lat_deg,
                  dst.alt_km * 1000,
                ]),
                width: 2.2,
                material: Cesium.Color.fromCssColorString("#06B6D4"),
              },
            })
          );
        }
      } else if (cue.delivered_via === "GS" && this.bundle.ground_stations.length) {
        const gs = this.bundle.ground_stations[0];
        this.extraEntities.push(
          this.viewer.entities.add({
            id: `cue-arc-${cue.cue_id}-GS`,
            polyline: {
              positions: Cesium.Cartesian3.fromDegreesArrayHeights([
                src.lon_deg,
                src.lat_deg,
                src.alt_km * 1000,
                gs.lon_deg,
                gs.lat_deg,
                0,
              ]),
              width: 1.5,
              material: new Cesium.PolylineDashMaterialProperty({
                color: Cesium.Color.fromCssColorString("#F59E0B"),
              }),
            },
          })
        );
      }
    }
  }

  setTime(t_s) {
    this.t_s = t_s;
    if (!this.bundle) return;
    if (this.mode === "cesium" && this.viewer) {
      const Cesium = this.cesium;
      const epoch = Cesium.JulianDate.fromIso8601(this.bundle.czml[0].clock.interval.split("/")[0]);
      this.viewer.clock.currentTime = Cesium.JulianDate.addSeconds(epoch, t_s, new Cesium.JulianDate());
      const bucket = Math.floor(t_s / 1200);
      if (bucket !== this.cloudLayerBucket) {
        this._updateCesiumCloudLayer(bucket);
      }
      this._syncCesiumCues(t_s);
      return;
    }
    const bucket = Math.floor(t_s / 1200);
    if (bucket !== this.cloudBucket && this.bundle.cloud_grid) {
      this.cloudBucket = bucket;
      const driftDeg = (this.bundle.cloud_grid.drift_deg_per_s || 0) * (bucket * 1200);
      this.cloudCanvas = createCloudTextureCanvas(this.bundle.cloud_grid, driftDeg);
    }
    this._renderCanvas();
  }

  setCloudsVisible(visible) {
    this.cloudsVisible = Boolean(visible);
    if (this.mode === "cesium" && this.cloudLayer) {
      this.cloudLayer.show = this.cloudsVisible;
      return;
    }
    this._renderCanvas();
  }

  setViewPreset(preset, { instant = false } = {}) {
    if (preset === "3d" || preset === "2d") {
      this.viewMode = preset;
      if (this.mode === "cesium" && this.viewer) {
        if (preset === "3d") this.viewer.scene.morphTo3D(0);
        else this.viewer.scene.morphTo2D(0);
      } else {
        this.viewZoom = preset === "3d" ? 1.05 : 1.0;
        this._renderCanvas();
      }
      this.onRendererReady(this.mode, this.viewMode);
      return;
    }

    if (preset === "singapore") {
      this.viewCenterLon = 103.82;
      this.viewCenterLat = 1.35;
      this.viewZoom = this.viewMode === "3d" ? 1.85 : 2.65;
      if (this.mode === "cesium" && this.viewer) {
        const destination = this.cesium.Cartesian3.fromDegrees(103.82, 1.35, 4200000);
        if (instant) this.viewer.camera.setView({ destination });
        else this.viewer.camera.flyTo({ destination, duration: 0.6 });
        return;
      }
    } else {
      this.viewCenterLon = 103.8;
      this.viewCenterLat = 1.35;
      this.viewZoom = 1.0;
      if (this.mode === "cesium" && this.viewer) {
        const destination = this.cesium.Cartesian3.fromDegrees(103.8, 1.35, 18500000);
        if (instant) this.viewer.camera.setView({ destination });
        else this.viewer.camera.flyTo({ destination, duration: 0.6 });
        return;
      }
    }
    this._renderCanvas();
  }

  centerOnConstellation(t_s, { instant = true } = {}) {
    if (!this.bundle || !this.bundle.sat_specs || !this.bundle.timeline) {
      this.setViewPreset("equatorial", { instant });
      return;
    }
    const positions = [];
    for (const spec of this.bundle.sat_specs) {
      const st = interpolateSatAt(this.bundle.timeline, spec.sat_id, t_s);
      if (st) positions.push(st);
    }
    const center = circularMeanLonLat(positions);
    if (!center) {
      this.setViewPreset("equatorial", { instant });
      return;
    }
    this.viewCenterLon = center.lonDeg;
    this.viewCenterLat = Math.max(-25, Math.min(25, center.latDeg));
    this.viewZoom = 1.0;
    if (this.mode === "cesium" && this.viewer) {
      const destination = this.cesium.Cartesian3.fromDegrees(center.lonDeg, center.latDeg, 18500000);
      if (instant) this.viewer.camera.setView({ destination });
      else this.viewer.camera.flyTo({ destination, duration: 0.6 });
      return;
    }
    this._renderCanvas();
  }

  focusSatellite(satId) {
    this.selectedSatId = satId;
    if (!this.bundle) return;
    const st = interpolateSatAt(this.bundle.timeline, satId, this.t_s);
    if (!st) return;
    if (this.mode === "cesium" && this.viewer) {
      this.viewer.camera.flyTo({
        destination: this.cesium.Cartesian3.fromDegrees(st.lon_deg, st.lat_deg, 5500000),
        duration: 0.6,
      });
      return;
    }
    this.viewCenterLon = st.lon_deg;
    this.viewCenterLat = Math.max(-25, Math.min(25, st.lat_deg));
    this.viewZoom = Math.max(this.viewZoom, 1.65);
    this._renderCanvas();
  }

  _project(lonDeg, latDeg, w, h) {
    if (this.viewMode === "3d") {
      const r = Math.min(w, h) * 0.43 * this.viewZoom;
      const cx = w / 2;
      const cy = h / 2;
      const lam = (lonDeg * Math.PI) / 180;
      const phi = (latDeg * Math.PI) / 180;
      const lam0 = (this.viewCenterLon * Math.PI) / 180;
      const phi0 = (this.viewCenterLat * Math.PI) / 180;
      const cosC = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam - lam0);
      const x = cx + r * Math.cos(phi) * Math.sin(lam - lam0);
      const y = cy - r * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam - lam0));
      return { x, y, visible: cosC >= 0, cosC };
    }
    const spanLon = 360 / this.viewZoom;
    const pxPerDeg = w / spanLon;
    let dLon = wrapLon(lonDeg - this.viewCenterLon);
    const x = w / 2 + dLon * pxPerDeg;
    const y = h / 2 - (latDeg - this.viewCenterLat) * pxPerDeg;
    return { x, y, visible: x >= -30 && x <= w + 30 && y >= -30 && y <= h + 30, dLon };
  }

  _renderCanvas() {
    if (!this.canvas || !this.ctx) return;
    const ctx = this.ctx;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#0B0F17";
    ctx.fillRect(0, 0, w, h);

    if (this.viewMode === "3d") {
      this._renderOrtho3D(ctx, w, h);
    } else {
      this._renderEquirect2D(ctx, w, h);
    }

    if (this.bundle) {
      this._renderOverlays(ctx, w, h);
    }

    ctx.restore();
  }

  _renderEquirect2D(ctx, w, h) {
    const spanLon = 360 / this.viewZoom;
    const pxPerDeg = w / spanLon;
    const mapH = 180 * pxPerDeg;
    const topY = h / 2 - (90 - this.viewCenterLat) * pxPerDeg;
    const shiftX = -((wrapLon(this.viewCenterLon) + 180) / 360) * (360 * pxPerDeg) + w / 2;

    const fullW = 360 * pxPerDeg;
    for (const tile of [-1, 0, 1]) {
      const ox = shiftX + tile * fullW;
      if (ox + fullW < 0 || ox > w) continue;
      ctx.drawImage(this.earthCanvas, ox, topY, fullW, mapH);
      if (this.cloudsVisible && this.cloudCanvas && this.bundle && this.bundle.cloud_grid) {
        const cg = this.bundle.cloud_grid;
        const cTop = h / 2 - (cg.lat_max - this.viewCenterLat) * pxPerDeg;
        const cH = (cg.lat_max - cg.lat_min) * pxPerDeg;
        ctx.drawImage(this.cloudCanvas, ox, cTop, fullW, cH);
      }
    }

    ctx.fillStyle = "#475569";
    ctx.font = '9px "JetBrains Mono", ui-monospace, monospace';
    for (const lat of [-10, 0, 10]) {
      const py = h / 2 - (lat - this.viewCenterLat) * pxPerDeg;
      if (py > 44 && py < h - 30) {
        ctx.fillText(lat === 0 ? "EQ 0°" : `${lat > 0 ? "+" : ""}${lat}°`, 10, py - 3);
      }
    }
  }

  _renderOrtho3D(ctx, w, h) {
    const r = Math.min(w, h) * 0.43 * this.viewZoom;
    const cx = w / 2;
    const cy = h / 2;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = "#0D1320";
    ctx.fill();
    ctx.strokeStyle = "#1E293B";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.clip();

    ctx.strokeStyle = "#172235";
    ctx.lineWidth = 0.8;
    for (let lon = -180; lon < 180; lon += 30) {
      ctx.beginPath();
      let pen = false;
      for (let lat = -85; lat <= 85; lat += 5) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else pen = false;
      }
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      let pen = false;
      for (let lon = -180; lon <= 180; lon += 5) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else pen = false;
      }
      ctx.stroke();
    }

    ctx.fillStyle = "#131C2E";
    ctx.strokeStyle = "#2B3B55";
    ctx.lineWidth = 1.0;
    for (const ring of WORLD_POLYGONS) {
      ctx.beginPath();
      let anyVisible = false;
      let pen = false;
      for (const [lon, lat] of ring) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          anyVisible = true;
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else {
          pen = false;
        }
      }
      if (anyVisible) {
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.save();
    ctx.strokeStyle = "rgba(6, 182, 212, 0.36)";
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1;
    for (const lat of [-10, 10]) {
      ctx.beginPath();
      let pen = false;
      for (let lon = -180; lon <= 180; lon += 4) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else pen = false;
      }
      ctx.stroke();
    }
    ctx.restore();

    if (this.cloudsVisible && this.bundle && this.bundle.cloud_grid) {
      const cg = this.bundle.cloud_grid;
      const rows = cg.rows;
      const cols = cg.cols;
      const driftDeg = (cg.drift_deg_per_s || 0) * (this.cloudBucket >= 0 ? this.cloudBucket * 1200 : 0);
      for (let rIdx = 0; rIdx < rows; rIdx += 1) {
        const lat = cg.lat_min + ((rIdx + 0.5) / rows) * (cg.lat_max - cg.lat_min);
        const row = cg.values[rIdx];
        for (let cIdx = 0; cIdx < cols; cIdx += 1) {
          const v = row[cIdx];
          if (v < 0.42) continue;
          const lon = wrapLon(cg.lon_min + ((cIdx + 0.5) / cols) * 360 + driftDeg);
          const p = this._project(lon, lat, w, h);
          if (!p.visible) continue;
          const alpha = Math.min(0.45, (v - 0.32) * 0.62);
          ctx.fillStyle = `rgba(203, 213, 225, ${alpha.toFixed(2)})`;
          const sz = Math.max(2.5, (r * 0.09) / 2.2);
          ctx.fillRect(p.x - sz * 0.6, p.y - sz * 0.35, sz * 1.2, sz * 0.7);
        }
      }
    }

    ctx.restore();
    ctx.beginPath();
    ctx.arc(cx, cy, r + 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(6, 182, 212, 0.28)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  _renderOverlays(ctx, w, h) {
    const bundle = this.bundle;
    const timeline = bundle.timeline || [];
    const t = this.t_s;

    // Ground station visibility rings and markers
    for (const gs of bundle.ground_stations || []) {
      const rKm = visibilityRadiusKm(550, gs.min_elevation_deg || 10);
      const angularDeg = (rKm / R_E_KM) * (180 / Math.PI);
      ctx.save();
      ctx.beginPath();
      let pen = false;
      let prevX = 0;
      for (let az = 0; az <= 360; az += 8) {
        const rad = (az * Math.PI) / 180;
        const lat = gs.lat_deg + angularDeg * Math.cos(rad);
        const lon = wrapLon(gs.lon_deg + (angularDeg * Math.sin(rad)) / Math.max(0.2, Math.cos((gs.lat_deg * Math.PI) / 180)));
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          if (!pen || Math.abs(p.x - prevX) > w * 0.4) {
            ctx.moveTo(p.x, p.y);
            pen = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
          prevX = p.x;
        } else {
          pen = false;
        }
      }
      ctx.fillStyle = "rgba(6, 182, 212, 0.06)";
      if (this.viewMode === "2d") ctx.fill();
      ctx.strokeStyle = "rgba(6, 182, 212, 0.78)";
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();

      const gp = this._project(gs.lon_deg, gs.lat_deg, w, h);
      if (gp.visible) {
        ctx.save();
        ctx.translate(gp.x, gp.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = "#38BDF8";
        ctx.fillRect(-3.5, -3.5, 7, 7);
        ctx.restore();
        ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = "#38BDF8";
        ctx.fillText(gs.station_id, gp.x + 8, gp.y + 12);
      }
    }

    // Maritime events
    for (const ev of bundle.events || []) {
      const ep = this._project(ev.lon_deg, ev.lat_deg, w, h);
      if (!ep.visible) continue;
      const isCapturedNow = ev.status === "CAPTURED" && (ev.captured_s === null || t >= ev.captured_s - 90);
      const isActive = t >= ev.start_s && t <= ev.end_s;
      ctx.save();
      if (ev.status === "CAPTURED") {
        ctx.fillStyle = isCapturedNow ? "#10B981" : "#F59E0B";
        ctx.strokeStyle = "#0B0F17";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(ep.x, ep.y - 4);
        ctx.lineTo(ep.x + 4, ep.y);
        ctx.lineTo(ep.x, ep.y + 4);
        ctx.lineTo(ep.x - 4, ep.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (ev.status === "DETECTED") {
        ctx.fillStyle = "#F59E0B";
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, isActive ? 3.4 : 2.5, 0, Math.PI * 2);
        ctx.fill();
        if (isActive) {
          ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(ep.x, ep.y, 6.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        ctx.fillStyle = isActive ? "rgba(148, 163, 184, 0.6)" : "rgba(100, 116, 139, 0.35)";
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Orbit ground tracks
    for (const spec of bundle.sat_specs || []) {
      const sid = spec.sat_id;
      const isScout = spec.role !== "OPTICAL_IMAGER";
      const trailStart = Math.max(0, t - 2400);
      ctx.save();
      ctx.strokeStyle = isScout ? "rgba(6, 182, 212, 0.22)" : "rgba(203, 213, 225, 0.16)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      let pen = false;
      let prevX = 0;
      for (const frame of timeline) {
        if (frame.t_s > t + 1200) break;
        const st = frame.sats[sid];
        if (!st) continue;
        const p = this._project(st.lon_deg, st.lat_deg, w, h);
        if (p.visible) {
          if (!pen || Math.abs(p.x - prevX) > w * 0.4) {
            ctx.moveTo(p.x, p.y);
            pen = true;
          } else ctx.lineTo(p.x, p.y);
          prevX = p.x;
        } else pen = false;
      }
      ctx.stroke();

      ctx.strokeStyle = isScout ? "rgba(6, 182, 212, 0.72)" : "rgba(203, 213, 225, 0.58)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      pen = false;
      prevX = 0;
      for (const frame of timeline) {
        if (frame.t_s < trailStart || frame.t_s > t) continue;
        const st = frame.sats[sid];
        if (!st) continue;
        const p = this._project(st.lon_deg, st.lat_deg, w, h);
        if (p.visible) {
          if (!pen || Math.abs(p.x - prevX) > w * 0.4) {
            ctx.moveTo(p.x, p.y);
            pen = true;
          } else ctx.lineTo(p.x, p.y);
          prevX = p.x;
        } else pen = false;
      }
      const cur = interpolateSatAt(timeline, sid, t);
      if (cur) {
        const cp = this._project(cur.lon_deg, cur.lat_deg, w, h);
        if (pen && cp.visible && Math.abs(cp.x - prevX) <= w * 0.4) {
          ctx.lineTo(cp.x, cp.y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Active ISL and GS cross-cue arcs
    const activeCues = (bundle.cues || []).filter((c) => t >= c.t_s - 60 && t <= c.t_s + 240);
    for (const cue of activeCues) {
      const src = interpolateSatAt(timeline, cue.source_sat_id, t);
      if (!src) continue;
      const sp = this._project(src.lon_deg, src.lat_deg, w, h);
      if (!sp.visible) continue;
      if (cue.delivered_via === "ISL" && cue.target_sat_ids.length) {
        for (const dstId of cue.target_sat_ids) {
          const dst = interpolateSatAt(timeline, dstId, t);
          if (!dst) continue;
          const dp = this._project(dst.lon_deg, dst.lat_deg, w, h);
          if (!dp.visible || Math.abs(sp.x - dp.x) > w * 0.5) continue;
          ctx.save();
          const mx = (sp.x + dp.x) / 2;
          const my = (sp.y + dp.y) / 2 - 22;
          ctx.strokeStyle = "#06B6D4";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.quadraticCurveTo(mx, my, dp.x, dp.y);
          ctx.stroke();
          ctx.fillStyle = "#67E8F9";
          const frac = Math.max(0.1, Math.min(0.9, (t - cue.t_s + 60) / 300));
          const px = (1 - frac) * (1 - frac) * sp.x + 2 * (1 - frac) * frac * mx + frac * frac * dp.x;
          const py = (1 - frac) * (1 - frac) * sp.y + 2 * (1 - frac) * frac * my + frac * frac * dp.y;
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (cue.delivered_via === "GS" && bundle.ground_stations.length) {
        const gs = bundle.ground_stations[0];
        const gp = this._project(gs.lon_deg, gs.lat_deg, w, h);
        if (gp.visible && Math.abs(sp.x - gp.x) <= w * 0.5) {
          ctx.save();
          ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(gp.x, gp.y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Satellites
    this.satScreenPts = [];
    const labelOffsets = [
      [10, -10],
      [10, 12],
      [-44, -10],
      [-44, 12],
      [10, 1],
    ];
    (bundle.sat_specs || []).forEach((spec, idx) => {
      const sid = spec.sat_id;
      const st = interpolateSatAt(timeline, sid, t);
      if (!st) return;
      const p = this._project(st.lon_deg, st.lat_deg, w, h);
      if (!p.visible) return;
      this.satScreenPts.push({ satId: sid, x: p.x, y: p.y });

      const isScout = spec.role !== "OPTICAL_IMAGER";
      const isSelected = sid === this.selectedSatId;
      const isSafe = st.mode === "SAFE_HOLD" || st.seu_active;
      const conjFloor = (bundle.envelope && bundle.envelope.conjunction_floor_m) || 1000;
      const hasConj = st.min_conjunction_dist_m < conjFloor * 2.5;
      const baseColor = isSafe ? "#EF4444" : isScout ? "#06B6D4" : "#F1F5F9";

      ctx.save();
      if (hasConj || isSafe) {
        ctx.strokeStyle = "#EF4444";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (isSelected) {
        ctx.strokeStyle = "#06B6D4";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (isScout) {
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = baseColor;
        ctx.strokeStyle = "#0B0F17";
        ctx.lineWidth = 1.2;
        ctx.fillRect(-4.5, -4.5, 9, 9);
        ctx.strokeRect(-4.5, -4.5, 9, 9);
      } else {
        ctx.fillStyle = baseColor;
        ctx.strokeStyle = "#0B0F17";
        ctx.lineWidth = 1.2;
        ctx.fillRect(p.x - 4, p.y - 4, 8, 8);
        ctx.strokeRect(p.x - 4, p.y - 4, 8, 8);
      }
      ctx.restore();

      const [ox, oy] = labelOffsets[idx % labelOffsets.length];
      ctx.save();
      ctx.font = '700 9.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = "rgba(11, 15, 23, 0.82)";
      ctx.fillRect(p.x + ox - 2, p.y + oy - 8, 38, 11);
      ctx.fillStyle = baseColor;
      ctx.fillText(sid, p.x + ox, p.y + oy);
      ctx.restore();
    });
  }
}
