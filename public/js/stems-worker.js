// Runs the heavy zip and MP3 work off the page's main thread so a large stems zip can't freeze the screen.
import { analyzeStemsZip } from "./stems.js";
import { mp3FrameStats } from "./mp3-frames.js";

self.onmessage = async (ev) => {
  const { id, kind, file } = ev.data || {};
  const step = (text) => self.postMessage({ id, step: text });
  try {
    step("Opening…");
    const buf = new Uint8Array(await file.arrayBuffer());
    if (kind === "mp3") {
      const s = mp3FrameStats(buf);
      self.postMessage({ id, result: { duration_ms: s.duration_ms } });
      return;
    }
    const r = await analyzeStemsZip(buf, file.name, step);
    const transfer = r.data.map((d) => d.buffer);
    self.postMessage({ id, result: r }, transfer);
  } catch (e) {
    self.postMessage({ id, error: e && e.message ? e.message : "Couldn't read that file." });
  }
};
