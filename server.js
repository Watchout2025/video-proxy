const express = require("express");
const { Readable } = require("stream");

const app = express();
const PORT = process.env.PORT || 3000;

// Default upstream (used by GET /video when no ?url= is given)
const DEFAULT_TARGET =
  process.env.TARGET_URL ||
  "https://bcdnxw.hakunaymatata.com/mkvdrama/f8c0ce9417e9ed89e995c75788af3b38.mp4?sign=75301667fba96c9d67a3b725d0332ca3&t=1795931837";

const SPOOF_ORIGIN = "https://movieboxonline.net";
const SPOOF_REFERER = "https://movieboxonline.net/";

// Only proxy these hosts (prevents your server being an open proxy)
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || "hakunaymatata.com")
  .split(",").map((h) => h.trim().toLowerCase());

const isAllowed = (u) =>
  ALLOWED_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith("." + h));

app.use((req, res, next) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Headers", "Range");
  res.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.get("/", (_req, res) => res.json({ status: "ok", usage: "/video  or  /video?url=<encoded upstream url>" }));

const handler = async (req, res) => {
  let target;
  try {
    target = new URL(req.targetUrl || req.query.url || DEFAULT_TARGET);
  } catch {
    return res.status(400).json({ error: "Invalid url" });
  }
  if (target.protocol !== "https:" || !isAllowed(target)) {
    return res.status(403).json({ error: "Host not allowed" });
  }

  // Mirrors the browser request. :authority/:method/:path/:scheme are set
  // automatically by the HTTP client from the target URL.
  const headers = {
    accept: "*/*",
    "accept-encoding": "identity",
    "accept-language": "en-US,en;q=0.9,hi;q=0.8",
    origin: SPOOF_ORIGIN,
    priority: "i",
    referer: SPOOF_REFERER,
    "sec-ch-ua": '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "sec-fetch-dest": "video",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "cross-site",
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
  };
  // Seeking: pass through the player's own range / if-range values
  if (req.headers.range) headers.range = req.headers.range;
  if (req.headers["if-range"]) headers["if-range"] = req.headers["if-range"];

  const controller = new AbortController();
  res.on("close", () => controller.abort()); // stop upstream if client leaves

  try {
    const upstream = await fetch(target, { headers, signal: controller.signal, redirect: "follow" });

    res.status(upstream.status);
    for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
      const v = upstream.headers.get(h);
      if (v) res.set(h, v);
    }
    if (!upstream.headers.get("accept-ranges")) res.set("Accept-Ranges", "bytes");

    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body).on("error", () => res.destroy()).pipe(res);
  } catch (err) {
    if (err.name === "AbortError") return;
    if (!res.headersSent) res.status(502).json({ error: "Upstream fetch failed", detail: err.message });
    else res.destroy();
  }
};

app.get("/video", handler);

// Short form: /mkvdrama/<file>.mp4?sign=...&t=...  ->  upstream CDN with same path + query
const UPSTREAM_ORIGIN = process.env.UPSTREAM_ORIGIN || "https://bcdnxw.hakunaymatata.com";
app.get("/mkvdrama/:file", (req, res) => {
  const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
  req.targetUrl = `${UPSTREAM_ORIGIN}/mkvdrama/${encodeURIComponent(req.params.file)}${qs}`;
  handler(req, res);
});

app.listen(PORT, () => console.log(`Proxy listening on ${PORT}`));
