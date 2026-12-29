import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { feature } from "topojson-client";
import { Play, RotateCcw, Download, Share2, Loader2 } from "lucide-react";
import { COUNTRY_MAP, CONTINENTS, tripKm, haversineKm, flagUrl } from "./data.js";
import { useLanguage } from "./i18n/LanguageContext.jsx";

/*
 * Tarjeta 3D animada (estilo "Reel"): globo terráqueo satélite con los viajes
 * dibujándose uno a uno. Todo se renderiza en el navegador (Three.js) con
 * texturas servidas desde el propio dominio, así el lienzo nunca queda
 * "contaminado" y se puede grabar con MediaRecorder.
 */

const W = 720, H = 1280, R = 100;
const DEG = Math.PI / 180;
const INTRO = 1.2, FINALE = 5.0;
// Reparto de cada tramo (fracción de su duración): cámara llega · se dibuja la ruta · pausa de llegada para leer ciudad/país/km
const DS = 0.18, DE = 0.72;
const FONT = "'Space Grotesk', 'Inter', 'Helvetica Neue', Arial, sans-serif";

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const clamp01 = v => clamp(v, 0, 1);
const ease = t => { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const easeOut = t => 1 - Math.pow(1 - clamp01(t), 3);

function llToVec(lat, lon, r = 1) {
  const phi = (90 - lat) * DEG, th = (lon + 180) * DEG;
  return new THREE.Vector3(-Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)).multiplyScalar(r);
}
function vecToLL(v) {
  const n = v.clone().normalize();
  const lat = 90 - Math.acos(clamp(n.y, -1, 1)) / DEG;
  let lon = Math.atan2(n.z, -n.x) / DEG - 180;
  if (lon < -180) lon += 360;
  return { lat, lon };
}
function slerpVec(a, b, t) {
  const d = clamp(a.dot(b), -1, 1), om = Math.acos(d);
  if (om < 1e-6) return a.clone();
  const s = Math.sin(om);
  return a.clone().multiplyScalar(Math.sin((1 - t) * om) / s).add(b.clone().multiplyScalar(Math.sin(t * om) / s));
}

function loadImage(src) {
  return new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/* ---------- Fronteras (TopoJSON world-atlas 110m, cargado bajo demanda) ---------- */
function inRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function polysOf(f) {
  const g = f && f.geometry;
  if (!g) return [];
  return g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
}
function featureContains(f, pt) {
  return polysOf(f).some(p => inRing(pt, p[0]) && !p.slice(1).some(h => inRing(pt, h)));
}

/* ---------- Datos: viajes -> tramos animables ---------- */
function stopCoords(s) {
  const c = COUNTRY_MAP[s.country];
  const lat = s.lat != null ? s.lat : c?.lat, lon = s.lon != null ? s.lon : c?.lon;
  return lat == null || lon == null ? null : { ...s, lat, lon, iso: c?.iso };
}
export function buildLegs(trips) {
  const sorted = [...trips].sort((a, b) => (a.trip_date || "").localeCompare(b.trip_date || ""));
  const legs = [];
  sorted.forEach((trip, ti) => {
    const pts = (trip.stops || []).map(stopCoords).filter(Boolean);
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) segs.push(haversineKm(pts[i], pts[i + 1]));
    const tot = segs.reduce((a, b) => a + b, 0);
    if (!tot) return;
    const isRoundTrip = trip.round_trip !== false;
    const alreadyClosed = pts.length > 2 && haversineKm(pts[0], pts[pts.length - 1]) < 1;
    const addReturn = isRoundTrip && !alreadyClosed;
    const km = tripKm(trip) ?? (tot * (addReturn ? 2 : 1));
    const dirFactor = addReturn ? 0.5 : 1;
    const mode = trip.mode || "avion";
    segs.forEach((h, i) => {
      if (h < 1) return;
      legs.push({ mode, from: pts[i], to: pts[i + 1], km: (km * dirFactor * h) / tot, trip: ti, isReturn: false, roundTrip: addReturn });
    });
    if (addReturn) {
      for (let i = segs.length - 1; i >= 0; i--) {
        const h = segs[i];
        if (h < 1) continue;
        legs.push({ mode, from: pts[i + 1], to: pts[i], km: (km * dirFactor * h) / tot, trip: ti, isReturn: true, roundTrip: true });
      }
    }
  });
  return legs;
}

/* ---------- Iconos de transporte (dibujados en el HUD) ---------- */
function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawPlaneTop(ctx) {
  // Avión visto desde arriba, morro hacia -y
  ctx.beginPath();
  ctx.moveTo(0, -46);
  ctx.bezierCurveTo(5, -44, 6, -36, 6, -26);
  ctx.lineTo(6, -12); ctx.lineTo(44, 8); ctx.lineTo(44, 16); ctx.lineTo(6, 6);
  ctx.lineTo(5, 28); ctx.lineTo(16, 37); ctx.lineTo(16, 43); ctx.lineTo(0, 39);
  ctx.lineTo(-16, 43); ctx.lineTo(-16, 37); ctx.lineTo(-5, 28); ctx.lineTo(-6, 6);
  ctx.lineTo(-44, 16); ctx.lineTo(-44, 8); ctx.lineTo(-6, -12); ctx.lineTo(-6, -26);
  ctx.bezierCurveTo(-6, -36, -5, -44, 0, -46);
  ctx.closePath(); ctx.fill();
}
function drawSideIcon(ctx, mode) {
  ctx.beginPath();
  if (mode === "coche") {
    rr(ctx, -40, -4, 80, 24, 9); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-22, -4); ctx.lineTo(-12, -22); ctx.lineTo(16, -22); ctx.lineTo(26, -4); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.arc(-20, 22, 10, 0, Math.PI * 2); ctx.arc(20, 22, 10, 0, Math.PI * 2); ctx.fill();
  } else if (mode === "tren") {
    rr(ctx, -40, -26, 80, 42, 11); ctx.fill();
    ctx.globalCompositeOperation = "destination-out";
    rr(ctx, -29, -18, 20, 14, 4); ctx.fill(); rr(ctx, -3, -18, 20, 14, 4); ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath(); ctx.arc(-18, 22, 9, 0, Math.PI * 2); ctx.arc(18, 22, 9, 0, Math.PI * 2); ctx.fill();
  } else {
    ctx.moveTo(-40, 14); ctx.lineTo(40, 14); ctx.lineTo(24, 30); ctx.lineTo(-24, 30); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-2, 12); ctx.lineTo(-2, -32); ctx.lineTo(28, 8); ctx.closePath(); ctx.fill();
  }
}

/* ---------- Motor 3D ---------- */
async function createEngine({ trips, kind, unit, locale, labels }) {
  const legs = buildLegs(trips);
  const n = legs.length;
  let legsEnd = INTRO, duration = INTRO + FINALE;
  const distFactor = unit === "mi" ? 0.621371 : 1;
  const unitLabel = unit === "mi" ? "mi" : "km";
  const fmt = v => Math.round(v * distFactor).toLocaleString(locale);
  let regionNames = null;
  try { regionNames = new Intl.DisplayNames([locale], { type: "region" }); } catch (e) { /* sin Intl */ }
  const countryLabel = (name, iso) => { try { return (iso && regionNames?.of(iso)) || name; } catch (e) { return name; } };

  // Estadísticas finales (mismo criterio que la tarjeta PNG)
  const countrySet = new Set();
  trips.forEach(tr => (tr.stops || []).forEach((s, i) => { if (i > 0 || kind === "all") countrySet.add(s.country); }));
  const continents = new Set([...countrySet].map(c => COUNTRY_MAP[c]?.cont).filter(Boolean)).size;
  const totalKm = legs.reduce((a, l) => a + l.km, 0);

  // --- Renderer (lienzo propio, fuera del DOM) ---
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x02040a, 1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.3, 4000);
  scene.add(camera);
  scene.add(new THREE.AmbientLight(0xffffff, 1.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(-0.6, 0.8, 1);
  camera.add(sun);

  // Estrellas
  {
    const g = new THREE.BufferGeometry(), N = 1800, pos = new Float32Array(N * 3);
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N; i++) {
      const v = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize().multiplyScalar(1800);
      pos.set([v.x, v.y, v.z], i * 3);
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.7, sizeAttenuation: false, transparent: true, opacity: 0.75 })));
  }

  // Texturas (mismo origen -> sin CORS)
  const loader = new THREE.TextureLoader();
  const loadTex = url => new Promise(res => loader.load(url, res, undefined, () => res(null)));
  const [earthTex, bumpTex, topo, logoImg] = await Promise.all([
    loadTex("/textures/earth-satellite.jpg"),
    loadTex("/textures/earth-bump.png"),
    import("world-atlas/countries-110m.json").then(m => m.default || m).catch(() => null),
    loadImage("/logo-v4.png"),
  ]);
  if (earthTex) { earthTex.colorSpace = THREE.SRGBColorSpace; earthTex.anisotropy = renderer.capabilities.getMaxAnisotropy(); }

  const globe = new THREE.Mesh(
    new THREE.SphereGeometry(R, 160, 120),
    new THREE.MeshPhongMaterial({ map: earthTex, bumpMap: bumpTex, bumpScale: 4, specular: new THREE.Color(0x0a1a2a), shininess: 8, color: earthTex ? 0xffffff : 0x1d4ed8 })
  );
  scene.add(globe);

  // Halo atmosférico
  const atmo = new THREE.Mesh(
    new THREE.SphereGeometry(R * 1.07, 96, 64),
    new THREE.ShaderMaterial({
      vertexShader: "varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: "varying vec3 vN; void main(){ float i = pow(clamp(0.70 - dot(vN, vec3(0.0,0.0,1.0)), 0.0, 1.0), 3.2); gl_FragColor = vec4(0.32, 0.64, 1.0, 1.0) * i * 1.15; }",
      side: THREE.BackSide, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    })
  );
  scene.add(atmo);

  // Capa de países (relleno azul en textura equirectangular)
  const features = topo ? feature(topo, topo.objects.countries).features : [];
  const featureCache = {};
  function featureFor(stop) {
    const key = stop.country;
    if (key in featureCache) return featureCache[key];
    const c = COUNTRY_MAP[stop.country];
    let f = features.find(ft => featureContains(ft, [stop.lon, stop.lat]));
    if (!f && c) f = features.find(ft => featureContains(ft, [c.lon, c.lat]));
    return (featureCache[key] = f || null);
  }
  const ovCanvas = document.createElement("canvas");
  ovCanvas.width = 2048; ovCanvas.height = 1024;
  const ovCtx = ovCanvas.getContext("2d");
  const ovTex = new THREE.CanvasTexture(ovCanvas);
  ovTex.colorSpace = THREE.SRGBColorSpace;
  const overlay = new THREE.Mesh(new THREE.SphereGeometry(R * 1.0012, 160, 120), new THREE.MeshBasicMaterial({ map: ovTex, transparent: true, depthWrite: false }));
  scene.add(overlay);
  function pathFeature(ctx, f, offset) {
    const w = ovCanvas.width, h = ovCanvas.height;
    polysOf(f).forEach(poly => poly.forEach(ring => {
      let prev = null, shift = 0;
      ring.forEach(([lon, lat], i) => {
        if (prev != null && Math.abs(lon - prev) > 180) shift += lon < prev ? 360 : -360;
        prev = lon;
        const x = ((lon + shift + 180) / 360) * w + offset, y = ((90 - lat) / 180) * h;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
    }));
  }
  let ovKey = "";
  const borderGroup = new THREE.Group();
  scene.add(borderGroup);
  const borderMats = [
    new LineMaterial({ color: 0x38bdf8, linewidth: 6, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false }),
    new LineMaterial({ color: 0x9fdcff, linewidth: 1.8, transparent: true, opacity: 0.9 }),
  ];
  borderMats.forEach(m => m.resolution.set(W, H));
  function setHighlight(activeName, activeStop, visitedNames) {
    const key = activeName + "|" + [...visitedNames].join(",");
    if (key === ovKey) return;
    ovKey = key;
    ovCtx.clearRect(0, 0, ovCanvas.width, ovCanvas.height);
    const drawSet = (names, fill) => {
      ovCtx.fillStyle = fill;
      names.forEach(({ name, stop }) => {
        const f = featureFor(stop);
        if (!f) return;
        [-ovCanvas.width, 0, ovCanvas.width].forEach(off => { ovCtx.beginPath(); pathFeature(ovCtx, f, off); ovCtx.fill("evenodd"); });
      });
    };
    drawSet([...visitedNames.values()], "rgba(56,189,248,0.13)");
    if (activeStop) drawSet([{ name: activeName, stop: activeStop }], "rgba(96,200,255,0.26)");
    ovTex.needsUpdate = true;
    // Contorno nítido del país activo
    borderGroup.children.forEach(c => c.geometry.dispose());
    borderGroup.clear();
    const f = activeStop ? featureFor(activeStop) : null;
    if (!f) return;
    const segs = [];
    polysOf(f).forEach(poly => {
      const ring = poly[0];
      for (let i = 0; i < ring.length - 1; i++) {
        const [lo1, la1] = ring[i], [lo2, la2] = ring[i + 1];
        if (Math.abs(lo2 - lo1) > 180) continue;
        const steps = Math.max(1, Math.ceil(Math.hypot(lo2 - lo1, la2 - la1) / 1));
        for (let k = 0; k < steps; k++) {
          const a = llToVec(la1 + ((la2 - la1) * k) / steps, lo1 + ((lo2 - lo1) * k) / steps, R * 1.0025);
          const b = llToVec(la1 + ((la2 - la1) * (k + 1)) / steps, lo1 + ((lo2 - lo1) * (k + 1)) / steps, R * 1.0025);
          segs.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
      }
    });
    if (!segs.length) return;
    borderMats.forEach(m => {
      const g = new LineSegmentsGeometry(); g.setPositions(segs);
      borderGroup.add(new LineSegments2(g, m));
    });
  }

  // Rutas: tres capas (halo, color, núcleo brillante)
  const routeMats = [
    new LineMaterial({ color: 0x0ea5e9, linewidth: 13, transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false }),
    new LineMaterial({ color: 0x2f9bff, linewidth: 5.5 }),
    new LineMaterial({ color: 0xe0f2fe, linewidth: 1.6 }),
  ];
  routeMats.forEach(m => { m.resolution.set(W, H); m.transparent = true; });
  const routeBaseOpacity = routeMats.map(m => m.opacity);
  legs.forEach((leg, li) => {
    const A = llToVec(leg.from.lat, leg.from.lon), B = llToVec(leg.to.lat, leg.to.lon);
    const theta = Math.acos(clamp(A.dot(B), -1, 1));
    const N = Math.round(clamp(theta * 200, 40, 240));
    const perp = new THREE.Vector3().crossVectors(A, B).normalize();
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const s = i / N;
      const p = slerpVec(A, B, s);
      let r = R * 1.004;
      if (leg.mode === "avion") {
        r += R * clamp(theta * 0.24, 0.012, 0.32) * Math.sin(Math.PI * s);
        if (leg.roundTrip && perp.lengthSq() > 0.5) {
          // Ligera separación lateral entre ida y vuelta (perp cambia de signo al invertir A y B)
          const sep = Math.sin(Math.PI * s) * clamp(theta * 0.04, 0.008, 0.05);
          p.addScaledVector(perp, sep).normalize();
        }
      } else {
        // Curva suave y elegante: un arco lateral con una ligera "S" (sin ruido ni zig-zag)
        const sg = leg.trip % 2 ? 1 : -1;
        const bow = Math.sin(Math.PI * s) * (leg.mode === "barco" ? 0.11 : 0.07);
        const sCurve = leg.mode === "barco" ? 0 : Math.sin(2 * Math.PI * s) * 0.02;
        const wig = sg * (bow + sCurve) * theta;
        if (perp.lengthSq() > 0.5) p.addScaledVector(perp, wig).normalize();
      }
      pts.push(p.multiplyScalar(r));
    }
    const flat = pts.flatMap(p => [p.x, p.y, p.z]);
    leg.A = A; leg.B = B; leg.theta = theta; leg.pts = pts; leg.N = N;
    leg.alt = R * clamp(theta * 1.6, 0.26, 2.4);
    leg.lines = routeMats.map(m => {
      const g = new LineGeometry(); g.setPositions(flat);
      const l = new Line2(g, m); l.computeLineDistances(); l.visible = false;
      scene.add(l); return l;
    });
  });

  // Duración de cada tramo: más lenta para tramos cortos/medios (vuelos europeos), vuelta algo más ágil y tope global si hay muchos viajes
  {
    let sum = 0;
    legs.forEach(l => {
      const base = clamp(1.9 + l.theta * 1.05, 1.9, 2.95);
      l.dur = l.isReturn ? base * 0.76 : base;
      l.ds = l.isReturn ? 0.08 : DS;
      l.de = l.isReturn ? 0.76 : DE;
      sum += l.dur;
    });
    const k = sum > 42 ? 42 / sum : 1;
    let acc = INTRO;
    legs.forEach(l => { l.dur = Math.max(l.isReturn ? 0.45 : 0.6, l.dur * k); l.t0 = acc; acc += l.dur; });
    legsEnd = acc; duration = legsEnd + FINALE;
  }

  // Banderas
  // Países visitados (mismos que cuenta "X countries") en orden de aparición, para las banderas del final
  const visitedList = [...countrySet];
  const finaleFlagIsos = [...new Set(visitedList.map(c => COUNTRY_MAP[c]?.iso).filter(Boolean))];
  const isos = [...new Set([...legs.flatMap(l => [l.from.iso, l.to.iso]), ...finaleFlagIsos].filter(Boolean))];
  const flagImgs = Object.fromEntries(await Promise.all(isos.map(async iso => [iso, await loadImage(flagUrl(iso))])));
  try { await document.fonts.load("800 40px 'Space Grotesk'"); await document.fonts.load("500 40px 'Space Grotesk'"); } catch (e) { /* fuente por defecto */ }

  // --- Cámara ---
  const allDirs = legs.flatMap(l => [l.A, l.B]);
  const centroid = allDirs.reduce((a, v) => a.add(v), new THREE.Vector3()).normalize();
  const cLL = allDirs.length ? vecToLL(centroid) : { lat: 30, lon: 0 };
  const first = legs[0];
  const introDir = tt => llToVec(clamp((first ? first.from.lat : 30) - 8, -60, 60), (first ? first.from.lon : 0) - 40 + tt * 14).normalize();
  const finalState = tf => ({ dir: llToVec(clamp(cLL.lat * 0.55, -35, 35), cLL.lon - 18 + tf * 9).normalize(), alt: R * 3.5, tilt: 0, lookDown: R * 0.3 });
  const legStart = l => ({ dir: l.A.clone(), alt: l.alt, tilt: 1, lookDown: 0 });
  const legEnd = l => ({ dir: l.B.clone(), alt: l.alt, tilt: 1, lookDown: 0 });
  function interpState(a, b, u) {
    const e = ease(u), ang = Math.acos(clamp(a.dir.dot(b.dir), -1, 1));
    return {
      dir: slerpVec(a.dir, b.dir, e).normalize(),
      alt: a.alt + (b.alt - a.alt) * e + Math.sin(Math.PI * e) * ang * R * 0.45,
      tilt: a.tilt + (b.tilt - a.tilt) * e,
      lookDown: a.lookDown + (b.lookDown - a.lookDown) * e,
    };
  }
  function applyCamera(st) {
    const dir = st.dir;
    const north = new THREE.Vector3(0, 1, 0).addScaledVector(dir, -dir.y);
    if (north.lengthSq() < 1e-6) north.set(0, 0, -1);
    north.normalize();
    camera.position.copy(dir).multiplyScalar(R + st.alt).addScaledVector(north, -st.alt * 0.8 * st.tilt);
    camera.up.copy(north);
    const k = clamp01(st.lookDown / (R * 0.3));
    camera.lookAt(dir.clone().multiplyScalar(R * (1 - k)).addScaledVector(north, -st.lookDown));
    camera.updateMatrixWorld();
  }

  function phaseAt(t) {
    if (t < INTRO || !n) return { phase: t < INTRO ? "intro" : "finale", tf: t - (n ? legsEnd : INTRO) };
    if (t < legsEnd) {
      let i = n - 1;
      for (let k = 0; k < n; k++) if (t < legs[k].t0 + legs[k].dur) { i = k; break; }
      return { phase: "leg", i, q: clamp01((t - legs[i].t0) / legs[i].dur) };
    }
    return { phase: "finale", tf: t - legsEnd };
  }
  const drawProgress = (leg, q) => (q < leg.ds ? 0 : q > leg.de ? 1 : ease((q - leg.ds) / (leg.de - leg.ds)));

  // --- HUD 2D ---
  const out = document.createElement("canvas");
  out.width = W; out.height = H;
  const ctx = out.getContext("2d");
  const tmpV = new THREE.Vector3();
  function project(p) {
    tmpV.copy(p).project(camera);
    return { x: (tmpV.x * 0.5 + 0.5) * W, y: (-tmpV.y * 0.5 + 0.5) * H, z: tmpV.z };
  }
  function visible(p) {
    const c = camera.position, d = p.clone().sub(c);
    const a = d.dot(d), b = 2 * c.dot(d), cc = c.dot(c) - R * R * 0.999;
    const disc = b * b - 4 * a * cc;
    if (disc < 0) return true;
    const t1 = (-b - Math.sqrt(disc)) / (2 * a);
    return !(t1 > 0 && t1 < 0.995);
  }
  function shadowText(text, x, y, font, color = "#fff", alpha = 1, align = "center") {
    ctx.save();
    ctx.globalAlpha = alpha; ctx.font = font; ctx.textAlign = align; ctx.textBaseline = "alphabetic";
    ctx.shadowColor = "rgba(0,0,0,0.75)"; ctx.shadowBlur = 14; ctx.shadowOffsetY = 3;
    ctx.fillStyle = color; ctx.fillText(text, x, y);
    ctx.restore();
  }
  function drawFlag(iso, x, y, w, h, alpha) {
    const img = flagImgs[iso];
    if (!img) return false;
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.shadowColor = "rgba(0,0,0,0.6)"; ctx.shadowBlur = 8;
    rr(ctx, x, y, w, h, Math.min(4, h / 4)); ctx.fillStyle = "#000"; ctx.fill();
    ctx.shadowColor = "transparent";
    rr(ctx, x, y, w, h, Math.min(4, h / 4)); ctx.clip();
    ctx.drawImage(img, x, y, w, h);
    ctx.restore();
    return true;
  }
  function drawMarker(p, alpha) {
    if (!visible(p)) return;
    const s = project(p);
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.shadowColor = "rgba(0,0,0,0.6)"; ctx.shadowBlur = 8;
    ctx.strokeStyle = "rgba(255,255,255,0.9)"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(s.x, s.y, 17, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(s.x, s.y, 5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  const PAD = 28;
  function drawCityLabel(stop, alpha) {
    if (alpha <= 0.01) return;
    const p = llToVec(stop.lat, stop.lon, R * 1.004);
    if (!visible(p)) return;
    const s = project(p);
    drawMarker(p, alpha);
    // Medimos el texto para que NUNCA se salga de pantalla
    const city = stop.city || stop.country;
    let cs = 44;
    ctx.font = "800 " + cs + "px " + FONT;
    while (cs > 26 && ctx.measureText(city).width > W - PAD * 2) { cs -= 2; ctx.font = "800 " + cs + "px " + FONT; }
    const cw = ctx.measureText(city).width;
    const cl = countryLabel(stop.country, stop.iso);
    const sub = "600 22px " + FONT;
    ctx.font = sub;
    const tw = ctx.measureText(cl).width, fw = 26, fh = 18;
    const subW = tw + fw + 8;
    const half = Math.max(cw, subW) / 2;
    const cx = clamp(s.x, PAD + half, W - PAD - half);
    const y = clamp(s.y - 46, 190, H - 300);
    shadowText(city, cx, y, "800 " + cs + "px " + FONT, "#fff", alpha);
    const x0 = cx - subW / 2;
    const hasFlag = drawFlag(stop.iso, x0, y + 9, fw, fh, alpha);
    shadowText(cl, hasFlag ? x0 + fw + 8 : cx - tw / 2, y + 25, sub, "#fff", alpha, "left");
  }
  function drawIcon(leg, s) {
    const fi = s * leg.N, i0 = Math.min(leg.N - 1, Math.floor(fi)), f = fi - i0;
    const p = leg.pts[i0].clone().lerp(leg.pts[i0 + 1], f);
    if (!visible(p)) return;
    const back = leg.pts[Math.max(0, i0 - 2)], ahead = leg.pts[Math.min(leg.N, i0 + 2)];
    const a = project(back), b = project(ahead), c = project(p);
    const dx = b.x - a.x, dy = b.y - a.y;
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.shadowColor = "rgba(0,0,0,0.6)"; ctx.shadowBlur = 12; ctx.shadowOffsetX = 4; ctx.shadowOffsetY = 6;
    // Mismo estilo para todos los medios: silueta blanca nítida con sombra suave
    ctx.fillStyle = "#ffffff";
    if (leg.mode === "avion") {
      ctx.rotate(Math.atan2(dx, -dy));
      ctx.scale(0.62, 0.62);
      drawPlaneTop(ctx);
    } else {
      ctx.scale(dx < 0 ? -0.62 : 0.62, 0.62);
      drawSideIcon(ctx, leg.mode);
    }
    ctx.restore();
  }
  function drawCountryBanner(stop, alpha) {
    if (alpha <= 0.01) return;
    const cl = countryLabel(stop.country, stop.iso);
    let fs = 46, font = "700 " + fs + "px " + FONT;
    ctx.font = font;
    while (fs > 28 && ctx.measureText(cl).width + 72 > W - PAD * 2) { fs -= 2; font = "700 " + fs + "px " + FONT; ctx.font = font; }
    const tw = ctx.measureText(cl).width, fw = 54, fh = 36;
    const x0 = W / 2 - (tw + fw + 18) / 2, y = H - 190;
    const hasFlag = drawFlag(stop.iso, x0, y - 33, fw, fh, alpha);
    shadowText(cl, hasFlag ? x0 + fw + 18 : W / 2 - tw / 2, y, font, "#fff", alpha, "left");
  }
  // Banderas de países visitados para el final (se omiten las que no cargaron)
  const finaleFlags = finaleFlagIsos.map(iso => flagImgs[iso]).filter(Boolean);
  function finaleFlagLayout(count) {
    if (!count) return { rows: [], fw: 0, fh: 0, gap: 0, rowGap: 0, height: 0 };
    const maxW = W - 64;
    const rowsN = count <= 10 ? 1 : count <= 24 ? 2 : count <= 42 ? 3 : Math.ceil(count / 14);
    const per = Math.ceil(count / rowsN);
    const gap = per <= 8 ? 12 : per <= 11 ? 10 : 8;
    const fw = Math.min(rowsN === 1 ? 64 : rowsN === 2 ? 56 : 48, Math.floor((maxW - (per - 1) * gap) / per));
    const fh = Math.round(fw * 0.68);
    const rowGap = rowsN > 2 ? 8 : 10;
    const rows = [];
    for (let i = 0; i < count; i += per) rows.push(count - i >= per ? per : count - i);
    // Filas equilibradas (p. ej. 17 -> 9 + 8)
    if (rows.length > 1) {
      const base = Math.floor(count / rows.length), extra = count % rows.length;
      rows.length = 0;
      for (let r = 0; r < (extra ? rowsN : rowsN); r++) rows.push(base + (r < extra ? 1 : 0));
    }
    return { rows, fw, fh, gap, rowGap, height: rows.length * fh + (rows.length - 1) * rowGap };
  }
  const flagLay = finaleFlagLayout(finaleFlags.length);
  function drawFinaleFlags(top, alpha) {
    if (!finaleFlags.length || alpha <= 0.01) return;
    const { rows, fw, fh, gap, rowGap } = flagLay;
    const rad = Math.min(6, fh / 4);
    let idx = 0;
    rows.forEach((cnt, ri) => {
      const rowW = cnt * fw + (cnt - 1) * gap;
      let x = W / 2 - rowW / 2;
      const y = top + ri * (fh + rowGap);
      for (let k = 0; k < cnt; k++, idx++) {
        const img = finaleFlags[idx];
        ctx.save(); ctx.globalAlpha = alpha;
        ctx.shadowColor = "rgba(0,0,0,0.6)"; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
        rr(ctx, x, y, fw, fh, rad); ctx.fillStyle = "#0b1220"; ctx.fill();
        ctx.shadowColor = "transparent"; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
        ctx.save(); rr(ctx, x, y, fw, fh, rad); ctx.clip();
        ctx.drawImage(img, x, y, fw, fh);
        ctx.restore();
        rr(ctx, x + 0.75, y + 0.75, fw - 1.5, fh - 1.5, rad); ctx.strokeStyle = "rgba(255,255,255,0.6)"; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.restore();
        x += fw + gap;
      }
    });
  }

  function fitFont(text, maxW, start, weight) {
    let s = start; ctx.font = weight + " " + s + "px " + FONT;
    while (s > 30 && ctx.measureText(text).width > maxW) { s -= 4; ctx.font = weight + " " + s + "px " + FONT; }
    return s;
  }

  // --- Fotograma ---
  function renderAt(tRaw) {
    const t = clamp(tRaw, 0, duration);
    const ph = phaseAt(t);
    // Cámara
    let st;
    if (ph.phase === "intro") st = { dir: introDir(t), alt: R * 3.6, tilt: 0, lookDown: 0 };
    else if (ph.phase === "leg") {
      const leg = legs[ph.i], q = ph.q;
      if (q < leg.ds) st = interpState(ph.i === 0 ? { dir: introDir(INTRO), alt: R * 3.6, tilt: 0, lookDown: 0 } : legEnd(legs[ph.i - 1]), legStart(leg), q / leg.ds);
      else if (q < leg.de) {
        const s = drawProgress(leg, q);
        st = { dir: slerpVec(leg.A, leg.B, s).normalize(), alt: leg.alt * (1 + (leg.mode === "avion" ? 0.35 : 0.1) * Math.sin(Math.PI * s)), tilt: 1, lookDown: 0 };
      } else st = legEnd(leg);
    } else {
      const tf = ph.tf;
      st = n ? (tf < 1.8 ? interpState(legEnd(legs[n - 1]), finalState(tf), tf / 1.8) : finalState(tf)) : finalState(tf);
    }
    applyCamera(st);

    // Rutas
    const visited = new Map();
    let activeStop = null, activeName = "";
    legs.forEach((leg, li) => {
      let s = 0;
      if (ph.phase === "finale") s = 1;
      else if (ph.phase === "leg") s = li < ph.i ? 1 : li === ph.i ? drawProgress(leg, ph.q) : 0;
      const segs = Math.round(s * leg.N);
      leg.lines.forEach(l => { l.visible = segs > 0; l.geometry.instanceCount = segs; });
      if (s >= 1 && !(ph.phase === "leg" && li === ph.i)) visited.set(leg.to.country, { name: leg.to.country, stop: leg.to });
    });
    if (ph.phase === "leg") {
      const leg = legs[ph.i];
      if (ph.q > leg.de - 0.16) { activeStop = leg.to; activeName = leg.to.country; }
      else if (ph.q < leg.ds && ph.i > 0) { activeStop = legs[ph.i - 1].to; activeName = activeStop.country; }
      if (ph.q > leg.de) visited.set(leg.to.country, { name: leg.to.country, stop: leg.to });
    }
    if (ph.phase === "finale" && n && ph.tf < 1.2) { const lt = legs[n - 1].to; activeStop = lt; activeName = lt.country; }
    // Final: desvanecer suavemente todas las rutas dibujadas durante el alejamiento de cámara
    const routeFade = ph.phase === "finale" ? 1 - ease(clamp01(ph.tf / 1.3)) : 1;
    routeMats.forEach((m, mi) => { m.opacity = routeBaseOpacity[mi] * routeFade; });
    if (routeFade <= 0.001) legs.forEach(leg => leg.lines.forEach(l => { l.visible = false; }));
    // En el final todos los países visitados quedan con el relleno sutil (sin contorno activo)
    if (ph.phase === "finale" && ph.tf >= 1.2) { activeStop = null; activeName = ""; }
    if (activeName) visited.delete(activeName);
    setHighlight(activeName, activeStop, visited);

    renderer.render(scene, camera);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(renderer.domElement, 0, 0, W, H);

    // Viñeta sutil arriba y abajo para legibilidad
    const vg = ctx.createLinearGradient(0, 0, 0, H);
    vg.addColorStop(0, "rgba(0,0,0,0.35)"); vg.addColorStop(0.16, "rgba(0,0,0,0)");
    vg.addColorStop(0.68, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(0,0,0,0.62)");
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);

    // Total acumulado (arriba)
    let runKm = 0;
    if (ph.phase === "leg") legs.forEach((l, li) => { runKm += li < ph.i ? l.km : li === ph.i ? l.km * drawProgress(l, ph.q) : 0; });
    else if (ph.phase === "finale") runKm = totalKm;
    const topAlpha = ph.phase === "intro" ? easeOut(t / INTRO) : ph.phase === "finale" ? 1 - clamp01(ph.tf / 0.8) : 1;
    if (topAlpha > 0.01) {
      shadowText(labels.brand, W / 2, 74, "700 18px " + FONT, "rgba(186,230,253,0.9)", topAlpha);
      shadowText(fmt(runKm) + " " + unitLabel, W / 2, 112, "800 34px " + FONT, "#fff", topAlpha);
    }

    if (ph.phase === "leg") {
      const leg = legs[ph.i], q = ph.q, s = drawProgress(leg, q);
      const prev = ph.i > 0 ? legs[ph.i - 1] : null;
      // Etiqueta del destino anterior desvaneciéndose
      if (prev && q < 0.14) { drawCityLabel(prev.to, 1 - q / 0.14); drawCountryBanner(prev.to, 1 - q / 0.14); }
      // Origen (si no coincide con el destino anterior)
      const sameAsPrev = prev && prev.to.city === leg.from.city && prev.to.country === leg.from.country;
      if (!sameAsPrev && q > 0.1 && q < 0.42) {
        const a = Math.min(clamp01((q - 0.1) / 0.08), clamp01((0.42 - q) / 0.08));
        drawCityLabel(leg.from, a);
      } else if (q > Math.min(0.15, leg.ds) && q < leg.de) drawMarker(llToVec(leg.from.lat, leg.from.lon, R * 1.004), 0.8);
      if (s > 0 && s < 1) drawIcon(leg, s);
      const la = clamp01((q - (leg.de - 0.12)) / 0.1);
      drawCityLabel(leg.to, la);
      drawCountryBanner(leg.to, la);
      // +km
      const ka = Math.min(clamp01((q - leg.ds - 0.03) / 0.08), 1 - clamp01((q - 0.9) / 0.1));
      if (ka > 0.01) {
        const txt = "+" + fmt(leg.km * s);
        ctx.font = "500 50px " + FONT;
        const tw = ctx.measureText(txt).width;
        shadowText(txt, W / 2 - 16, H * 0.635, "500 50px " + FONT, "rgba(255,255,255,0.92)", ka);
        shadowText(unitLabel, W / 2 - 16 + tw / 2 + 6, H * 0.635, "500 20px " + FONT, "rgba(255,255,255,0.8)", ka, "left");
      }
    }

    if (ph.phase === "finale" && n && ph.tf < 1.0) {
      const a = 1 - clamp01(ph.tf / 1.0);
      drawCityLabel(legs[n - 1].to, a);
    }

    if (ph.phase === "finale") {
      const fa = clamp01((ph.tf - 0.6) / 0.9);
      if (fa > 0.01) {
        const g = ctx.createLinearGradient(0, H * 0.62, 0, H);
        g.addColorStop(0, "rgba(2,4,10,0)"); g.addColorStop(1, "rgba(2,4,10," + 0.8 * fa + ")");
        ctx.fillStyle = g; ctx.fillRect(0, H * 0.62, W, H * 0.38);
        const val = fmt(totalKm); // total exacto, sin cuenta atrás ni saltos
        const size = fitFont(val + " " + unitLabel, W - 90, flagLay.rows.length > 2 ? 108 : 118, "800");
        ctx.font = "800 " + size + "px " + FONT;
        const vw = ctx.measureText(val).width;
        ctx.font = "700 " + Math.round(size * 0.4) + "px " + FONT;
        const uw = ctx.measureText(unitLabel).width;
        const x0 = W / 2 - (vw + 14 + uw) / 2;
        // Reparto vertical: total · estadísticas · banderas · travel-mapping.app (sin solapar el globo ni el borde inferior)
        const brandTop = H - 102;
        const flagsH = flagLay.height;
        const blockBottom = brandTop - 34; // margen sobre el logo
        const flagsTop = flagsH ? blockBottom - flagsH : blockBottom;
        const subBase = flagsH ? flagsTop - 26 : blockBottom - 10;
        const yb = subBase - 56;
        shadowText(val, x0, yb, "800 " + size + "px " + FONT, "#ffffff", fa, "left");
        shadowText(unitLabel, x0 + vw + 14, yb, "700 " + Math.round(size * 0.4) + "px " + FONT, "#7dd3fc", fa, "left");
        const tripsCount = trips.length;
        const subtitle = tripsCount + " " + labels.trips + " · " + countrySet.size + " " + labels.countries + " · " + continents + "/" + CONTINENTS.length + " " + labels.continents;
        shadowText(subtitle, W / 2, subBase, "600 27px " + FONT, "rgba(226,232,240,0.92)", fa);
        const fla = clamp01((ph.tf - 1.0) / 0.9);
        drawFinaleFlags(flagsTop, fla);
        const ba = clamp01((ph.tf - 1.2) / 0.8);
        const brandFont = "700 26px " + FONT;
        ctx.font = brandFont;
        const bw = ctx.measureText("travel-mapping.app").width, lw = logoImg ? 34 : 0;
        const bx = W / 2 - (bw + lw + (lw ? 10 : 0)) / 2;
        if (logoImg) { ctx.save(); ctx.globalAlpha = ba; ctx.drawImage(logoImg, bx, H - 102, lw, lw * (logoImg.height / logoImg.width)); ctx.restore(); }
        shadowText("travel-mapping.app", bx + lw + (lw ? 10 : 0), H - 76, brandFont, "#7dd3fc", ba, "left");
      }
    }
    return out;
  }

  function dispose() {
    scene.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { m.map?.dispose?.(); m.dispose(); });
    });
    [earthTex, bumpTex, ovTex].forEach(tx => tx?.dispose());
    renderer.dispose();
    renderer.forceContextLoss?.();
  }

  renderAt(0);
  return { canvas: out, renderAt, duration, dispose, legsCount: n };
}

function pickMime() {
  if (typeof MediaRecorder === "undefined") return null;
  const opts = ["video/mp4;codecs=avc1.42E01E", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  return opts.find(m => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } }) || null;
}

const ShareCard3D = forwardRef(function ShareCard3D({ trips, kind = "all", unit = "km", ui, autoPlay = true }, ref) {
  const { t, locale } = useLanguage();
  const hostRef = useRef(null);
  const barRef = useRef(null);
  const engineRef = useRef(null);
  const rafRef = useRef(0);
  const readyRef = useRef(null);
  const exportRef = useRef(null);
  const [status, setStatus] = useState("loading");
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [video, setVideo] = useState(null);
  const C = ui || { ink: "#0c1729", inkLine: "#2b3c5c", paper: "#efe6d2", brass: "#c1913f", textDim: "#94a3c4" };

  useImperativeHandle(ref, () => ({
    ready: () => readyRef.current,
    renderAt: tt => engineRef.current?.renderAt(tt),
    get duration() { return engineRef.current?.duration || 0; },
    get canvas() { return engineRef.current?.canvas || null; },
    stop: () => { cancelAnimationFrame(rafRef.current); setPlaying(false); },
  }), []);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading"); setVideo(null);
    const labels = {
      brand: t("card3dBrand"), trips: t("card3dTrips"), countries: t("countries").toLowerCase(), continents: t("card3dContinents"),
    };
    readyRef.current = (async () => {
      let engine;
      try {
        engine = await createEngine({ trips, kind, unit, locale, labels });
      } catch (e) {
        console.error("No se pudo crear el globo 3D:", e);
        if (!cancelled) setStatus("nowebgl");
        return false;
      }
      if (cancelled) { engine.dispose(); return false; }
      engineRef.current = engine;
      const cv = engine.canvas;
      cv.style.width = "100%"; cv.style.height = "100%"; cv.style.display = "block"; cv.style.borderRadius = "14px";
      hostRef.current?.replaceChildren(cv);
      setStatus("ready");
      if (autoPlay) play();
      return true;
    })();
    return () => {
      cancelled = true;
      if (exportRef.current) {
        exportRef.current.cancelled = true;
        exportRef.current = null;
        setRecording(false); setPlaying(false);
      }
      cancelAnimationFrame(rafRef.current);
      engineRef.current?.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trips, kind, unit, locale]);

  function runLoop(onEnd) {
    const engine = engineRef.current;
    if (!engine) return;
    cancelAnimationFrame(rafRef.current);
    const t0 = performance.now();
    const step = () => {
      const e = engineRef.current;
      if (!e) return;
      const tt = (performance.now() - t0) / 1000;
      e.renderAt(tt);
      if (barRef.current) barRef.current.style.width = Math.min(100, (tt / e.duration) * 100) + "%";
      if (tt < e.duration) rafRef.current = requestAnimationFrame(step);
      else onEnd && onEnd();
    };
    step();
  }
  function play() {
    setPlaying(true);
    runLoop(() => setPlaying(false));
  }

  function downloadVideo(blob) {
    const type = blob.type.startsWith("video/webm") ? "video/webm" : "video/mp4";
    const ext = type === "video/mp4" ? "mp4" : "webm";
    const url = URL.createObjectURL(blob);
    setVideo(v => { if (v) URL.revokeObjectURL(v.url); return { url, ext, type, blob }; });
    const a = document.createElement("a");
    a.href = url; a.download = "travel-mapping-3d." + ext; a.click();
  }

  function recordRealtime(engine, mime, isCancelled) {
    return new Promise((resolve, reject) => {
      let stream, rec;
      try {
        stream = engine.canvas.captureStream(30);
        rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
      } catch (e) {
        stream?.getTracks().forEach(tr => tr.stop());
        reject(e);
        return;
      }
      const chunks = [];
      let watchdog = 0, stopTimer = 0, ended = false;
      const cleanup = () => {
        clearInterval(watchdog); clearTimeout(stopTimer);
        cancelAnimationFrame(rafRef.current);
        stream.getTracks().forEach(tr => tr.stop());
      };
      rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = e => {
        if (ended) return;
        ended = true;
        try { if (rec.state !== "inactive") rec.stop(); } catch (err) { /* detenido */ }
        cleanup();
        reject(e.error || new Error("No se pudo grabar el vídeo"));
      };
      rec.onstop = () => {
        if (ended) return;
        ended = true; cleanup();
        const actual = rec.mimeType || mime;
        const type = actual.startsWith("video/mp4") ? "video/mp4" : "video/webm";
        if (!chunks.length) { reject(new Error("La grabación está vacía")); return; }
        resolve(new Blob(chunks, { type }));
      };
      const finish = () => {
        if (!stopTimer) stopTimer = setTimeout(() => { if (rec.state !== "inactive") rec.stop(); }, 300);
      };
      try {
        rec.start(500);
        const t0 = performance.now();
        runLoop(finish);
        // Si la pestaña deja de animar, el temporizador termina la grabación cuando puede.
        watchdog = setInterval(() => {
          if (isCancelled()) {
            if (ended) return;
            ended = true;
            rec.onstop = null;
            try { if (rec.state !== "inactive") rec.stop(); } catch (e) { /* detenido */ }
            cleanup();
            resolve(null);
            return;
          }
          if ((performance.now() - t0) / 1000 >= engine.duration && document.hidden) {
            cancelAnimationFrame(rafRef.current);
            engine.renderAt(engine.duration);
            try { stream.getVideoTracks()[0]?.requestFrame?.(); } catch (e) { /* opcional */ }
            finish();
          }
        }, 250);
      } catch (e) {
        ended = true; cleanup(); reject(e);
      }
    });
  }

  async function record() {
    const engine = engineRef.current;
    if (!engine || exportRef.current) {
      if (!engine) alert(t("card3dNoRecord"));
      return;
    }
    const job = { cancelled: false };
    exportRef.current = job;
    const isCancelled = () => job.cancelled || engineRef.current !== engine;
    cancelAnimationFrame(rafRef.current);
    setRecording(true); setPlaying(true);
    let wakeLock = null;
    try {
      try {
        if (navigator.wakeLock?.request) {
          navigator.wakeLock.request("screen").then(lock => {
            if (exportRef.current !== job || isCancelled()) lock.release().catch(() => {});
            else wakeLock = lock;
          }).catch(() => {});
        }
      } catch (e) { /* opcional */ }

      let blob = null;
      // La biblioteca se descarga solo al crear un vídeo, mientras se graba la animación.
      const exporterPromise = import("./shareCardVideo.js").catch(e => {
        console.warn("No se pudo cargar el exportador MP4:", e);
        return null;
      });
      const mime = engine.canvas.captureStream ? pickMime() : null;
      let recorded = null;
      if (mime?.startsWith("video/mp4")) {
        try {
          recorded = await recordRealtime(engine, mime, isCancelled);
        } catch (e) {
          if (isCancelled()) return;
          console.warn("No se pudo grabar MP4 directamente:", e);
        }
        if (isCancelled()) return;
      }

      const exporter = await exporterPromise;
      if (isCancelled()) return;
      if (recorded && exporter) {
        try {
          // Reempaqueta sin recodificar: conserva la calidad y el tiempo de grabación original.
          blob = await exporter.normalizeRecording(recorded, engine.duration);
        } catch (e) {
          console.warn("No se pudo convertir la grabación a MP4 estándar:", e);
        }
      }
      if (isCancelled()) return;

      if (!blob && exporter) {
        try {
          blob = await exporter.exportCanvasMP4(engine, {
            isCancelled,
            onProgress: p => { if (barRef.current && !isCancelled()) barRef.current.style.width = (p * 100) + "%"; },
          });
        } catch (e) {
          if (isCancelled()) return;
          console.warn("No se pudo exportar directamente a MP4:", e);
        }
      }
      if (isCancelled()) return;

      if (!blob && recorded) blob = recorded;
      if (!blob) {
        if (!mime) { alert(t("card3dNoRecord")); return; }
        blob = await recordRealtime(engine, mime, isCancelled);
      }
      if (isCancelled()) return;
      engine.renderAt(engine.duration);
      if (barRef.current) barRef.current.style.width = "100%";
      downloadVideo(blob);
    } catch (e) {
      if (!isCancelled()) {
        console.error("No se pudo grabar el vídeo:", e);
        alert(t("card3dNoRecord"));
      }
    } finally {
      if (wakeLock) wakeLock.release().catch(() => {});
      if (exportRef.current === job) {
        exportRef.current = null;
        setRecording(false); setPlaying(false);
      }
    }
  }

  async function shareVideo() {
    if (!video) return;
    const file = new File([video.blob], "travel-mapping-3d." + video.ext, { type: video.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: t("shareTitle") }); } catch (e) { /* cancelado */ }
    } else {
      const a = document.createElement("a"); a.href = video.url; a.download = file.name; a.click();
    }
  }

  const btn = (primary) => ({
    display: "flex", alignItems: "center", gap: 6, padding: "9px 14px", borderRadius: 10, cursor: "pointer", fontSize: 13,
    fontWeight: primary ? 600 : 500, background: primary ? C.brass : "none", color: primary ? C.ink : C.paper,
    border: primary ? "none" : "1px solid " + C.inkLine, opacity: status !== "ready" || recording ? 0.5 : 1,
  });

  if (status === "nowebgl") {
    return <div style={{ fontSize: 12, color: C.textDim, textAlign: "center", padding: 16 }}>{t("card3dNoWebGL")}</div>;
  }

  return (
    <div>
      <div style={{ position: "relative", width: "100%", maxWidth: 300, aspectRatio: "9 / 16", margin: "0 auto 10px", borderRadius: 14, overflow: "hidden", background: "#02040a", border: "1px solid " + C.inkLine }}>
        <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
        {status === "loading" && (
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, color: "#94a3c4", fontSize: 12 }}>
            <Loader2 size={22} style={{ animation: "spin 1s linear infinite" }} />
            {t("card3dLoading")}
            <style>{"@keyframes spin { to { transform: rotate(360deg); } }"}</style>
          </div>
        )}
        {recording && (
          <div style={{ position: "absolute", top: 10, left: 10, display: "flex", alignItems: "center", gap: 6, background: "rgba(0,0,0,0.55)", color: "#fff", fontSize: 11, padding: "4px 8px", borderRadius: 8 }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: "#ef4444" }} /> {t("card3dRecording")}
          </div>
        )}
      </div>
      <div style={{ maxWidth: 300, height: 4, margin: "0 auto 14px", background: C.inkLine, borderRadius: 2, overflow: "hidden" }}>
        <div ref={barRef} style={{ width: 0, height: "100%", background: "#38bdf8" }} />
      </div>
      <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
        <button onClick={play} disabled={status !== "ready" || playing || recording} style={btn(false)}>
          {playing ? <Loader2 size={14} /> : video || !autoPlay ? <RotateCcw size={14} /> : <Play size={14} />} {playing ? t("card3dPlaying") : t("card3dReplay")}
        </button>
        <button onClick={record} disabled={status !== "ready" || recording} style={btn(true)}>
          <Download size={14} /> {recording ? t("card3dRecording") : t("card3dDownload")}
        </button>
        {video && (
          <button onClick={shareVideo} style={btn(false)}>
            <Share2 size={14} /> {t("share")}
          </button>
        )}
      </div>
      <div style={{ fontSize: 10.5, color: C.textDim, textAlign: "center", marginTop: 10, lineHeight: 1.4 }}>{t("card3dHintRecord")}</div>
    </div>
  );
});

export default ShareCard3D;
