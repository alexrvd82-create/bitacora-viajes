import {
  Output, BufferTarget, Mp4OutputFormat, CanvasSource, Quality, canEncodeVideo,
  Input, BlobSource, MP4, EncodedPacketSink, EncodedVideoPacketSource,
} from "mediabunny";

const FPS = 30;
const BITRATE = 8_000_000;

function createOutput() {
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  return { target, output };
}
function toBlob(target) {
  if (!target.buffer || !target.buffer.byteLength) throw new Error("El vídeo generado está vacío");
  return new Blob([target.buffer], { type: "video/mp4" });
}
async function cancelOutput(output) {
  try { if (output.state !== "finalized" && output.state !== "canceled") await output.cancel(); } catch (e) { /* ya cerrado */ }
}
export class VideoExportCancelled extends Error {}

function check(isCancelled) {
  if (isCancelled()) throw new VideoExportCancelled("Exportación cancelada");
}
// Deja pintar la interfaz sin depender de requestAnimationFrame, que se detiene en segundo plano.
function yieldToBrowser() {
  return new Promise(resolve => {
    if (typeof MessageChannel !== "undefined") {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { ch.port1.close(); ch.port2.close(); resolve(); };
      ch.port2.postMessage(null);
    } else setTimeout(resolve, 0);
  });
}
function withTimeout(promise, ms, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => { reject(new Error("El codificador de vídeo no responde")); onTimeout?.(); }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Renderiza cada fotograma en su instante exacto: un móvil lento no pierde fotogramas ni corta el final.
export async function exportCanvasMP4(engine, { onProgress, isCancelled = () => false } = {}) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return null;
  const { width, height } = engine.canvas;
  const quality = new Quality({ bitrate: BITRATE });
  let config = null;
  // H.264 Baseline es compatible con reproductores Android antiguos, iPhone y redes sociales.
  for (const fullCodecString of ["avc1.420020", "avc1.42e020"]) {
    try {
      const c = await VideoEncoder.isConfigSupported({
        codec: fullCodecString, width, height, bitrate: BITRATE, framerate: FPS, avc: { format: "avc" },
      });
      if (c.supported) { config = { codec: "avc", quality, fullCodecString, keyFrameInterval: 2 }; break; }
    } catch (e) { /* probar siguiente perfil */ }
  }
  if (!config && await canEncodeVideo("avc", { width, height, quality, frameRate: FPS })) {
    config = { codec: "avc", quality, keyFrameInterval: 2 };
  }
  check(isCancelled);
  if (!config) return null;

  const { target, output } = createOutput();
  let stalled = false;
  const stall = () => { stalled = true; void cancelOutput(output); };
  const wait = p => withTimeout(p, 20000, stall);
  try {
    const source = new CanvasSource(engine.canvas, config);
    output.addVideoTrack(source, { frameRate: FPS });
    await wait(output.start());
    const count = Math.max(1, Math.ceil(engine.duration * FPS - 1e-6));
    let lastYield = performance.now();
    for (let i = 0; i < count; i++) {
      check(isCancelled);
      if (stalled) throw new Error("El codificador de vídeo no responde");
      const t = i / FPS;
      // El último fotograma muestra el final exacto de la animación.
      engine.renderAt(i === count - 1 ? engine.duration : t);
      await wait(source.add(t, 1 / FPS));
      onProgress?.((i + 1) / count);
      if (performance.now() - lastYield > 50) {
        await yieldToBrowser();
        lastYield = performance.now();
      }
    }
    check(isCancelled);
    await wait(output.finalize());
    check(isCancelled);
    return toBlob(target);
  } catch (e) {
    if (!stalled) void cancelOutput(output);
    throw e;
  }
}

// Convierte una grabación de MediaRecorder en un MP4 normal, con el índice al principio.
export async function normalizeRecording(blob, expectedDuration = 0) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  let output = null;
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("La grabación no contiene vídeo");
    const codec = await track.getCodec();
    const created = createOutput();
    output = created.output;

    if (codec === "avc") {
      const decoderConfig = await track.getDecoderConfig();
      if (!decoderConfig) throw new Error("Falta la configuración del vídeo");
      const packets = [];
      for await (const packet of new EncodedPacketSink(track).packets()) packets.push(packet);
      if (!packets.length) throw new Error("La grabación está vacía");

      const source = new EncodedVideoPacketSource("avc");
      output.addVideoTrack(source);
      await output.start();
      const first = Math.min(...packets.map(p => p.timestamp));
      const ordered = packets.map(p => p.timestamp).sort((a, b) => a - b);
      const next = new Map();
      for (let i = 0; i < ordered.length - 1; i++) next.set(ordered[i], ordered[i + 1]);
      const last = ordered[ordered.length - 1];
      for (let i = 0; i < packets.length; i++) {
        const p = packets[i];
        const following = next.get(p.timestamp);
        let duration = following !== undefined && following > p.timestamp
          ? following - p.timestamp
          : (p.duration > 0 ? p.duration : 1 / FPS);
        // Mantiene el fotograma final hasta completar la duración de la animación.
        if (p.timestamp === last && expectedDuration > 0) {
          duration = Math.max(duration, expectedDuration - (p.timestamp - first));
        }
        await source.add(
          p.clone({ timestamp: p.timestamp - first, duration }),
          i === 0 ? { decoderConfig } : undefined,
        );
      }
      await output.finalize();
      return toBlob(created.target);
    }

    throw new Error("La grabación no es H.264");
  } finally {
    input.dispose();
    if (output && output.state !== "pending" && output.state !== "finalized") void cancelOutput(output);
  }
}
