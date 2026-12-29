import { useState, useRef, lazy, Suspense } from "react";
import { Share2, Download, Image as ImageIcon, Video } from "lucide-react";
import { COUNTRY_MAP, CONTINENTS, tripKm, flagUrl, TOTAL_COUNTRIES } from "./data.js";
import { visitedCapitals } from "./capitals.js";
import { bt } from "./badgeStrings.js";
import { track } from "./analytics.js";
import { useLanguage } from "./i18n/LanguageContext.jsx";

// Tarjeta 3D animada (globo + rutas): se carga solo cuando hace falta, para no
// meter Three.js en el paquete principal de la app.
const ShareCard3D = lazy(() => import("./ShareCard3D.jsx"));

// Colores de la propia tarjeta generada (imagen): se queda con su estilo oscuro de marca
// siempre, para que se vea igual la compartas desde el tema claro o el oscuro de la app.
// Colores de la propia tarjeta generada (imagen), en versión clara y oscura, según el tema de la app.
const CARD_THEMES = {
  dark: {
    bgStops: ["#0a1526", "#132038", "#1a2a4a"],
    brassRGB: "193,145,63", tealRGB: "95,212,196",
    ink: "#0c1729", inkLine: "#2b3c5c",
    paper: "#efe6d2", brass: "#c1913f", textDim: "#eef1f8",
    blockOverlay: ["rgba(255,255,255,0.07)", "rgba(255,255,255,0.02)"],
  },
  light: {
    bgStops: ["#fbf4e5", "#f3e7cd", "#ecdca8"],
    brassRGB: "138,90,30", tealRGB: "13,110,99",
    ink: "#f6efe0", inkLine: "#c9b280",
    paper: "#161108", brass: "#6b3f10", textDim: "#161108",
    blockOverlay: ["rgba(255,255,255,0.55)", "rgba(255,255,255,0.25)"],
  },
};
// (colores usados solo por el panel de controles de la web, no por la imagen generada)
const ink = "#0c1729", inkPanel = "#16233d", inkLine = "#2b3c5c", paper = "#efe6d2", brass = "#c1913f", teal = "#3f7a76", textDim = "#94a3c4";
const EARTH_CIRCUMFERENCE_KM = 40075;
const MOON_DISTANCE_KM = 384400;

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* Iconos sencillos dibujados a mano, mismo estilo de línea para los 4 medios (no dependen de la fuente de emoji del sistema) */
function drawModeIcon(ctx, mode, cx, cy, size, color) {
  ctx.save();
  ctx.translate(cx, cy);
  const s = size / 100;
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (mode === "avion") {
    // Silueta de avión clásica (fuselaje + alas + timón + cola), más reconocible que un polígono suelto
    ctx.moveTo(36, 16);
    ctx.lineTo(36, 8);
    ctx.lineTo(4, -12);
    ctx.lineTo(4, -34);
    ctx.lineTo(-2, -40);
    ctx.lineTo(-8, -34);
    ctx.lineTo(-8, -12);
    ctx.lineTo(-40, 8);
    ctx.lineTo(-40, 16);
    ctx.lineTo(-8, 6);
    ctx.lineTo(-8, 28);
    ctx.lineTo(-18, 34);
    ctx.lineTo(-18, 40);
    ctx.lineTo(-2, 36);
    ctx.lineTo(14, 40);
    ctx.lineTo(14, 34);
    ctx.lineTo(4, 28);
    ctx.lineTo(4, 6);
    ctx.closePath();
    ctx.fill();
  } else if (mode === "coche") {
    roundRect(ctx, -44, -6, 88, 28, 10); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-24, -6); ctx.lineTo(-14, -26); ctx.lineTo(18, -26); ctx.lineTo(28, -6);
    ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.arc(-20, 24, 11, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(20, 24, 11, 0, Math.PI * 2); ctx.fill();
  } else if (mode === "tren") {
    roundRect(ctx, -44, -28, 88, 46, 12); ctx.fill();
    ctx.globalCompositeOperation = "destination-out";
    roundRect(ctx, -32, -20, 22, 16, 4); ctx.fill();
    roundRect(ctx, -4, -20, 22, 16, 4); ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath(); ctx.arc(-20, 24, 11, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(20, 24, 11, 0, Math.PI * 2); ctx.fill();
  } else if (mode === "barco") {
    ctx.moveTo(-40, 18); ctx.lineTo(40, 18); ctx.lineTo(24, 34); ctx.lineTo(-24, 34);
    ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-2, 18); ctx.lineTo(-2, -34); ctx.lineTo(28, 12);
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
}

export default function ShareCard({ trips, theme, dark = true, unit = "km" }) {
  const { t, locale, lang } = useLanguage();
  const MODE_LABELS = {
    avion: t("modePlane").toUpperCase(),
    coche: t("modeCar").toUpperCase(),
    tren: t("modeTrain").toUpperCase(),
    barco: t("modeBoat").toUpperCase(),
  };
  const ui = theme || { ink, inkPanel, inkLine, paper, brass, teal, textDim };
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [imgUrl, setImgUrl] = useState(null);
  const [generating, setGenerating] = useState(false);
  // "png" = tarjeta estática de siempre (por defecto) · "video" = tarjeta animada con globo 3D (Reel)
  const [cardMode, setCardMode] = useState("png");
  const [videoCard, setVideoCard] = useState(null);
  const canvasRef = useRef(null);

  const filtered = trips.filter(t => {
    if (!t.trip_date) return false;
    if (start && t.trip_date < start) return false;
    if (end && t.trip_date > end) return false;
    return true;
  });

  function pad2(n) { return String(n).padStart(2, "0"); }
  function ytdRange() {
    const now = new Date();
    return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}` };
  }
  // kind: "dates" = rango elegido · "ytd" = lo que va de año · "all" = toda la vida (incluye viajes sin fecha)
  function pickTrips(kind) {
    if (kind === "all") return trips;
    if (kind === "ytd") {
      const { from, to } = ytdRange();
      return trips.filter(x => x.trip_date && x.trip_date >= from && x.trip_date <= to);
    }
    return filtered;
  }

  function generate(kind = "dates") {
    if (cardMode === "video") {
      setVideoCard({ trips: pickTrips(kind), kind, key: Date.now() });
      track("card3d_generated");
      return;
    }
    return generatePng(kind);
  }

  async function generatePng(kind = "dates") {
    setGenerating(true);
    const cardTrips = pickTrips(kind);
    try {
      await document.fonts.load('800 100px "Space Grotesk"');
      await document.fonts.ready;
    } catch (e) { /* si falla, sigue con la fuente por defecto */ }
    const C = CARD_THEMES[dark ? "dark" : "light"];
    const sortedTrips = [...cardTrips].sort((a, b) => (a.trip_date || "").localeCompare(b.trip_date || ""));
    const countrySet = new Set(), citySet = new Set();
    const kmByMode = { avion: 0, coche: 0, tren: 0, barco: 0 };
    cardTrips.forEach(t => {
      // La primera parada de cada viaje es el origen (normalmente siempre el
      // mismo país) — no cuenta como "país visitado" para no repetirlo tarjeta tras tarjeta.
      t.stops.forEach((s, i) => {
        // En la tarjeta "total" se cuentan todos los países (incluido el de origen), igual que el historial global
        if (i > 0 || kind === "all") countrySet.add(s.country);
        citySet.add(`${s.city}, ${s.country}`);
      });
      const km = tripKm(t);
      if (km != null) kmByMode[t.mode] += km;
    });
    const kmTotal = Object.values(kmByMode).reduce((a, b) => a + b, 0);
    const countries = [...countrySet];

    // Distribución de las banderas: deben caber todas, en filas, achicándolas cuantas más haya
    const maxRowW = 1080 - 160;
    let flagW, flagH, flagGap;
    if (countries.length <= 5) { flagW = 150; flagH = 102; flagGap = 26; }
    else if (countries.length <= 10) { flagW = 118; flagH = 80; flagGap = 20; }
    else if (countries.length <= 18) { flagW = 92; flagH = 63; flagGap = 16; }
    else if (countries.length <= 30) { flagW = 72; flagH = 49; flagGap = 12; }
    else { flagW = 56; flagH = 38; flagGap = 10; }
    const flagsPerRow = Math.max(1, Math.floor((maxRowW + flagGap) / (flagW + flagGap)));
    const flagRows = [];
    for (let i = 0; i < countries.length; i += flagsPerRow) flagRows.push(countries.slice(i, i + flagsPerRow));

    // Cobertura mundial de toda la vida (todos los viajes, no solo el rango de fechas elegido)
    const lifetimeCountrySet = new Set();
    trips.forEach(t => t.stops.forEach(s => lifetimeCountrySet.add(s.country)));
    const lifetimePct = (lifetimeCountrySet.size / TOTAL_COUNTRIES) * 100;
    const lifetimeContinents = new Set([...lifetimeCountrySet].map(n => COUNTRY_MAP[n]?.cont).filter(Boolean)).size;

    // Alto del lienzo calculado a partir de dónde termina de verdad el
    // contenido (690 inicial + bloques fijos + filas de banderas), para que
    // el pie SIEMPRE quede justo debajo, sin solapes ni huecos de sobra.
    const FOOTER_BLOCK_H = 280;
    const contentEndY = 2056 + flagRows.length * flagH + (flagRows.length - 1) * flagGap;
    const W = 1080, H = contentEndY + FOOTER_BLOCK_H;
    const canvas = canvasRef.current;
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext("2d");

    // Fondo moderno: degradado + halo de luz
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, C.bgStops[0]);
    grad.addColorStop(0.55, C.bgStops[1]);
    grad.addColorStop(1, C.bgStops[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W * 0.78, 300, 40, W * 0.78, 300, 650);
    glow.addColorStop(0, `rgba(${C.brassRGB},${dark ? 0.22 : 0.16})`);
    glow.addColorStop(1, `rgba(${C.brassRGB},0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // Marca de agua: el logo en grande, muy sutil, detrás de todo el contenido
    const watermarkImg = await loadImage(dark ? "/logo-v4-paper.png" : "/logo-v4-ink.png");
    if (watermarkImg) {
      ctx.save();
      ctx.globalAlpha = dark ? 0.14 : 0.20;
      ctx.translate(W / 2, H / 2);
      ctx.rotate((-8 * Math.PI) / 180);
      const wmW = W * 1.35, wmH = wmW * (watermarkImg.height / watermarkImg.width);
      ctx.drawImage(watermarkImg, -wmW / 2, -wmH / 2, wmW, wmH);
      ctx.restore();
    }

    // Marca de la app
    ctx.textAlign = "left";
    ctx.fillStyle = C.brass;
    ctx.font = "700 30px 'IBM Plex Mono', monospace";
    ctx.fillText(t("cardBrand"), 70, 100);

    // Rango de fechas, tipografía grande moderna
    ctx.fillStyle = C.paper;
    const datedSorted = sortedTrips.filter(x => x.trip_date);
    const rangeText = kind === "ytd"
      ? `${fmtDate(ytdRange().from)} — ${fmtDate(ytdRange().to)}`
      : kind === "dates" && start && end
        ? `${fmtDate(start)} — ${fmtDate(end)}`
        : datedSorted.length ? `${fmtDate(datedSorted[0].trip_date)} — ${fmtDate(datedSorted[datedSorted.length - 1].trip_date)}` : t("myTrip");
    const rangeSize = fitFontSize(ctx, rangeText, 900, 108, s => `800 ${s}px 'Space Grotesk', sans-serif`);
    ctx.font = `800 ${rangeSize}px 'Space Grotesk', sans-serif`;
    wrapLeftText(ctx, rangeText, 70, 250, 940, rangeSize * 1.15);

    // Línea acento
    ctx.strokeStyle = `rgba(${C.brassRGB},0.55)`;
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(70, 460); ctx.lineTo(360, 460); ctx.stroke();

    let y = 690;

    // KM total — número hero, grande, se autoajusta para no salirse
    ctx.textAlign = "center";
    ctx.fillStyle = C.brass;
    const distFactor = unit === "mi" ? 0.621371 : 1;
    const kmText = Math.round(kmTotal * distFactor).toLocaleString(locale);
    const kmSize = fitFontSize(ctx, kmText, 940, 260, s => `800 ${s}px 'Space Grotesk', sans-serif`);
    ctx.font = `800 ${kmSize}px 'Space Grotesk', sans-serif`;
    ctx.fillText(kmText, W / 2, y);
    ctx.fillStyle = C.textDim;
    ctx.font = "800 40px 'IBM Plex Mono', monospace";
    ctx.fillText(t(unit === "mi" ? "cardMiTraveled" : "cardKmTraveled"), W / 2, y + 72);

    const earthLoops = kmTotal / EARTH_CIRCUMFERENCE_KM;
    const equivText = kmTotal >= MOON_DISTANCE_KM
      ? `🌍 ${(kmTotal / MOON_DISTANCE_KM).toFixed(2)} ${t("equivMoon")}`
      : earthLoops >= 1
        ? `🌍 ${earthLoops.toFixed(2)} ${t("equivWorld")}`
        : `🌍 ${Math.min(earthLoops * 100, 100).toFixed(1)}% ${t("equivWorldPct")}`;
    const equivSize = fitFontSize(ctx, equivText, 900, 46, s => `700 ${s}px 'IBM Plex Mono', monospace`);
    ctx.font = `700 ${equivSize}px 'IBM Plex Mono', monospace`;
    ctx.fillStyle = C.paper;
    ctx.fillText(equivText, W / 2, y + 130);

    y += 230;

    // Chips de km por medio
    const modes = ["avion", "coche", "tren", "barco"].filter(m => kmByMode[m] > 0);
    const blockH = 210;
    const blockW = (W - 160 - (modes.length - 1) * 22) / Math.max(modes.length, 1);
    modes.forEach((m, i) => {
      const x = 80 + i * (blockW + 22);
      const cardGrad = ctx.createLinearGradient(x, y, x, y + blockH);
      cardGrad.addColorStop(0, C.blockOverlay[0]);
      cardGrad.addColorStop(1, C.blockOverlay[1]);
      ctx.fillStyle = cardGrad;
      roundRect(ctx, x, y, blockW, blockH, 22); ctx.fill();
      ctx.strokeStyle = `rgba(${C.brassRGB},0.35)`; ctx.lineWidth = 2;
      roundRect(ctx, x, y, blockW, blockH, 22); ctx.stroke();
      ctx.textAlign = "center";
      drawModeIcon(ctx, m, x + blockW / 2, y + 68, 86, C.paper);
      const modeKmText = Math.round(kmByMode[m] * distFactor).toLocaleString(locale);
      const modeKmSize = fitFontSize(ctx, modeKmText, blockW - 20, 46, s => `800 ${s}px 'Space Grotesk', sans-serif`);
      ctx.font = `800 ${modeKmSize}px 'Space Grotesk', sans-serif`;
      ctx.fillStyle = C.brass;
      ctx.fillText(modeKmText, x + blockW / 2, y + 154);
      ctx.font = "800 25px 'IBM Plex Mono', monospace";
      ctx.fillStyle = C.textDim;
      ctx.fillText(MODE_LABELS[m], x + blockW / 2, y + 188);
    });
    y += blockH + 140;

    // Países / ciudades / tramos
    const mint = "#5fd4c4", coral = "#e8916a";
    const capitalSet = visitedCapitals(cardTrips, { skipOrigin: kind !== "all" });
    const stats = [
      { value: countrySet.size, label: t("countries"), accent: C.brass },
      { value: capitalSet.size, label: bt(locale, "capitalsCard"), accent: "#a99cf5" },
      { value: citySet.size, label: t("cities"), accent: mint },
      { value: cardTrips.length, label: t("shareTrayectos"), accent: coral },
    ];
    const sW = (W - 160) / stats.length;
    stats.forEach((s, i) => {
      const x = 80 + i * sW + sW / 2;
      ctx.textAlign = "center";
      ctx.fillStyle = s.accent;
      roundRect(ctx, x - 16, y - 90, 32, 6, 3); ctx.fill();
      ctx.font = "800 96px 'Space Grotesk', sans-serif";
      ctx.fillStyle = C.paper;
      ctx.fillText(s.value, x, y);
      let lblSize = 29;
      ctx.font = `800 ${lblSize}px 'IBM Plex Mono', monospace`;
      while (lblSize > 16 && ctx.measureText(s.label).width > sW - 16) {
        lblSize -= 1;
        ctx.font = `800 ${lblSize}px 'IBM Plex Mono', monospace`;
      }
      ctx.fillStyle = C.textDim;
      ctx.fillText(s.label, x, y + 50);
    });
    y += 130;

    ctx.strokeStyle = C.inkLine; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(140, y); ctx.lineTo(W - 140, y); ctx.stroke();
    y += 90;

    // Países visitados, con banderas
    ctx.font = "800 31px 'IBM Plex Mono', monospace";
    ctx.fillStyle = C.textDim;
    ctx.textAlign = "center";
    ctx.fillText(t("visitedInPeriod"), W / 2, y);
    y += 76;

    const imgs = await Promise.all(countries.map(name => {
      const c = COUNTRY_MAP[name];
      return c ? loadImage(flagUrl(c.iso)) : Promise.resolve(null);
    }));
    let imgIdx = 0;
    flagRows.forEach((row, rowIdx) => {
      const rowW = row.length * flagW + (row.length - 1) * flagGap;
      let fx = (W - rowW) / 2;
      row.forEach(() => {
        const img = imgs[imgIdx++];
        if (img) {
          ctx.save();
          roundRect(ctx, fx, y, flagW, flagH, 12); ctx.clip();
          ctx.drawImage(img, fx, y, flagW, flagH);
          ctx.restore();
          ctx.strokeStyle = `rgba(${C.brassRGB},0.5)`; ctx.lineWidth = 2;
          roundRect(ctx, fx, y, flagW, flagH, 12); ctx.stroke();
        }
        fx += flagW + flagGap;
      });
      y += flagH + (rowIdx < flagRows.length - 1 ? flagGap : 90);
    });

    // Historial global — sin caja propia, flota igual que el resto de la tarjeta
    const covH = 340;
    ctx.textAlign = "center";
    ctx.font = "800 26px 'IBM Plex Mono', monospace";
    ctx.fillStyle = C.textDim;
    ctx.fillText(t("globalHistory"), W / 2, y + 50);
    ctx.font = "800 96px 'Space Grotesk', sans-serif";
    ctx.fillStyle = C.brass;
    ctx.fillText(`${lifetimePct.toFixed(1)}%`, W / 2, y + 170);
    ctx.font = "700 34px 'IBM Plex Mono', monospace";
    ctx.fillStyle = C.paper;
    ctx.fillText(`${lifetimeCountrySet.size}/${TOTAL_COUNTRIES} · ${t("worldCountries")}`, W / 2, y + 252);
    ctx.font = "700 26px 'IBM Plex Mono', monospace";
    ctx.fillStyle = C.textDim;
    ctx.fillText(`${lifetimeContinents}/${CONTINENTS.length} · ${bt(locale, "continentsCard")}`, W / 2, y + 308);
    y += covH + 60;

    // Pie — con margen de seguridad generoso respecto al borde inferior, para
    // que no quede tapado por los botones/iconos propios de Instagram u otras
    // apps cuando la imagen se comparte como historia.
    ctx.textAlign = "center";
    ctx.font = "700 30px 'IBM Plex Mono', monospace";
    ctx.fillStyle = C.textDim;
    ctx.fillText(t("footerTag"), W / 2, contentEndY + 70);
    const urlColor = dark ? "#ffc857" : "#a0431e";
    const urlText = "travel-mapping.app";
    const urlSize = fitFontSize(ctx, urlText, W - 100, 44, s => `800 ${s}px 'Space Grotesk', sans-serif`);
    ctx.font = `800 ${urlSize}px 'Space Grotesk', sans-serif`;
    ctx.fillStyle = urlColor;
    ctx.fillText(urlText, W / 2, contentEndY + 130);

    setImgUrl(canvas.toDataURL("image/png"));
    setGenerating(false);
    track("card_generated");
  }

  function fitFontSize(ctx, text, maxWidth, startSize, fontSpec) {
    let size = startSize;
    ctx.font = fontSpec(size);
    while (size > 40 && ctx.measureText(text).width > maxWidth) {
      size -= 6;
      ctx.font = fontSpec(size);
    }
    return size;
  }

  function fmtDate(d) {
    const [y, m, day] = d.split("-");
    const date = new Date(Date.UTC(parseInt(y), parseInt(m) - 1, parseInt(day)));
    const monthAbbr = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(date).toUpperCase().replace(".", "");
    return `${parseInt(day)} ${monthAbbr} ${y}`;
  }

  function wrapLeftText(ctx, text, x, y, maxWidth, lineHeight) {
    const words = text.split(" ");
    let line = "", lines = [];
    words.forEach(w => {
      const test = line ? line + " " + w : w;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
      else line = test;
    });
    lines.push(line);
    lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
  }

  function download() {
    const a = document.createElement("a");
    a.href = imgUrl; a.download = "travel-maps.png";
    a.click();
  }

  async function share() {
    const res = await fetch(imgUrl);
    const blob = await res.blob();
    const file = new File([blob], "travel-maps.png", { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: t("shareTitle") });
    } else {
      download();
    }
  }

  return (
    <div style={{ background: ui.inkPanel, border: `1px solid ${ui.inkLine}`, borderRadius: 14, padding: 18, marginBottom: 24 }}>
      <div style={{ fontFamily: "'IBM Plex Mono',monospace", fontSize: 12, letterSpacing: "0.1em", color: ui.brass, marginBottom: 12 }}>
        {t("shareSummary")}
      </div>
      <div role="tablist" style={{ display: "flex", gap: 6, marginBottom: 14, background: ui.ink, border: `1px solid ${ui.inkLine}`, borderRadius: 12, padding: 4 }}>
        {[["png", ImageIcon, "cardPngTab"], ["video", Video, "card3dTab"]].map(([m, Icon, key]) => (
          <button key={m} role="tab" aria-selected={cardMode === m} onClick={() => setCardMode(m)}
            style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, padding: "8px 10px", borderRadius: 9, border: "none", cursor: "pointer", fontSize: 12.5, fontWeight: 600,
              background: cardMode === m ? ui.brass : "transparent", color: cardMode === m ? ui.ink : ui.textDim }}>
            <Icon size={14} /> {t(key)}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
        <div>
          <label style={{ fontSize: 10, color: ui.textDim, fontFamily: "'IBM Plex Mono',monospace" }}>{t("from")}</label>
          <input type="date" value={start} onChange={e => setStart(e.target.value)}
            style={{ display: "block", marginTop: 4, background: ui.ink, border: `1px solid ${ui.inkLine}`, color: ui.paper, borderRadius: 10, padding: 8, fontSize: 12 }} />
        </div>
        <div>
          <label style={{ fontSize: 10, color: ui.textDim, fontFamily: "'IBM Plex Mono',monospace" }}>{t("to")}</label>
          <input type="date" value={end} onChange={e => setEnd(e.target.value)}
            style={{ display: "block", marginTop: 4, background: ui.ink, border: `1px solid ${ui.inkLine}`, color: ui.paper, borderRadius: 10, padding: 8, fontSize: 12 }} />
        </div>
        <div style={{ alignSelf: "flex-end" }}>
          <button onClick={() => generate("dates")} disabled={generating || (!start && !end) || filtered.length === 0}
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 16px", background: ui.brass, color: ui.ink, border: "none", borderRadius: 10, fontWeight: 600, fontSize: 13, cursor: "pointer", opacity: generating || (!start && !end) || filtered.length === 0 ? 0.5 : 1 }}>
            <ImageIcon size={15} /> {generating ? t("generating") : t("generateCard")}
          </button>
        </div>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
        {[["ytd", "cardYear"], ["all", "cardAll"]].map(([kind, key]) => (
          <button key={kind} onClick={() => generate(kind)} disabled={generating || trips.length === 0}
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 16px", background: "none", color: ui.brass, border: `1px solid ${ui.brass}`, borderRadius: 10, fontWeight: 600, fontSize: 13, cursor: "pointer", opacity: generating || trips.length === 0 ? 0.5 : 1 }}>
            <ImageIcon size={15} /> {bt(locale, key)}
          </button>
        ))}
      </div>
      {start && end && filtered.length === 0 && (
        <div style={{ fontSize: 11, color: ui.textDim, marginBottom: 10 }}>{t("noTripsInRange")}</div>
      )}

      <canvas ref={canvasRef} style={{ display: "none" }} />

      {cardMode === "video" && !videoCard && (
        <div style={{ fontSize: 11, color: ui.textDim, marginBottom: 6 }}>{t("card3dHint")}</div>
      )}
      {cardMode === "video" && videoCard && (
        <Suspense fallback={<div style={{ fontSize: 12, color: ui.textDim, textAlign: "center", padding: 24 }}>{t("card3dLoading")}</div>}>
          <ShareCard3D key={videoCard.key} trips={videoCard.trips} kind={videoCard.kind} unit={unit} ui={ui} />
        </Suspense>
      )}

      {cardMode === "png" && imgUrl && (
        <div>
          <img src={imgUrl} alt={t("tripSummaryAlt")} style={{ width: "100%", maxWidth: 280, borderRadius: 14, border: `1px solid ${ui.inkLine}`, display: "block", margin: "0 auto 14px" }} />
          <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
            <button onClick={download} style={{ display: "flex", alignItems: "center", gap: 6, padding: "9px 16px", background: "none", border: `1px solid ${ui.inkLine}`, color: ui.paper, borderRadius: 10, cursor: "pointer", fontSize: 13 }}>
              <Download size={14} /> {t("download")}
            </button>
            <button onClick={share} style={{ display: "flex", alignItems: "center", gap: 6, padding: "9px 16px", background: ui.brass, border: "none", color: ui.ink, borderRadius: 10, cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
              <Share2 size={14} /> {t("share")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
