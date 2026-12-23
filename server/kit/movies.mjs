#!/usr/bin/env node
// ASN Server movies page: lists the videos/songs in a folder and plays them in any browser on the home Wi-Fi
// (smart TV browser, laptop, phone). VLC can also open a file's link directly (Open network stream).
//   node movies.mjs [folder] [port]      default folder ~/media, port 8090
import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import os from "node:os";
const ROOT = path.resolve(process.argv[2] || path.join(os.homedir(), "media"));
const PORT = Number(process.argv[3] || 8090);
const TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg" };
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// encode each part, so names with # or ? still play
const enc = (f) => f.split("/").map(encodeURIComponent).join("/");

function list(dir, rel = "") {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const r = path.posix.join(rel, e.name);
    if (e.isDirectory()) out = out.concat(list(path.join(dir, e.name), r));
    else if (TYPES[path.extname(e.name).toLowerCase()]) out.push(r);
  }
  return out.sort();
}

http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent(new URL(req.url, "http://x").pathname); }
  catch { res.writeHead(400); return res.end("bad address"); }
  if (url === "/") {
    const files = fs.existsSync(ROOT) ? list(ROOT) : [];
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><meta name=viewport content="width=device-width"><title>ASN Server movies</title>
<body style="font:20px system-ui;margin:24px;background:#10131a;color:#eef"><h1>🎬 ASN Server</h1>
${files.length ? files.map((f) => `<p><a style="color:#7fb2ff" href="/play/${enc(f)}">▶ ${esc(f)}</a></p>`).join("") : `<p>No videos yet. Copy them into ${esc(ROOT)}</p>`}</body>`);
  }
  if (url.startsWith("/play/")) {
    const f = url.slice(6);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><title>${esc(f)}</title><body style="margin:0;background:#000">
<video src="/file/${enc(f)}" controls autoplay style="width:100vw;height:100vh"></video>`);
  }
  if (url.startsWith("/file/")) {
    const p = path.resolve(ROOT, "." + url.slice(5));
    if (!p.startsWith(ROOT + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404); return res.end("not found"); }
    const size = fs.statSync(p).size, type = TYPES[path.extname(p).toLowerCase()] || "application/octet-stream";
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (m) { // seeking support
      const start = m[1] ? Number(m[1]) : size - Number(m[2]), end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start >= size || start < 0 || end < start) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
      return fs.createReadStream(p, { start, end }).pipe(res);
    }
    res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": size });
    return fs.createReadStream(p).pipe(res);
  }
  res.writeHead(404); res.end("not found");
}).listen(PORT, "0.0.0.0", () => console.log(`movies page: http://<phone-ip>:${PORT}  (folder ${ROOT})`));
