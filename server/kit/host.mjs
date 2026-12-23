#!/usr/bin/env node
// Send an .html file to your Telegram bot: it is hosted on this phone and you get a link.
// Commands in Telegram: /list   /delete <id>
import fs from "node:fs"; import http from "node:http"; import os from "node:os"; import path from "node:path";
import crypto from "node:crypto"; import { spawn, execFileSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const SITES = path.join(os.homedir(), "sites"), STATE = path.join(DIR, "host-state.json");
const PORT = 8091;
const { token, chat } = JSON.parse(fs.readFileSync(path.join(DIR, "config.json"), "utf8")).telegram || {};
if (!token || !chat) { console.log("Run 'asn telegram' first."); process.exit(1); }
const API = process.env.TG_API || "https://api.telegram.org";
let publicUrl = "", state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : { offset: 0 };
fs.mkdirSync(SITES, { recursive: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, body) {
  const r = await fetch(`${API}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description);
  return j.result;
}
const say = (text) => api("sendMessage", { chat_id: chat, text, disable_web_page_preview: true });

function lanIp() {
  try { for (const n of Object.values(os.networkInterfaces()).flat()) if (n.family === "IPv4" && !n.internal && /^(192\.168|10\.|172\.)/.test(n.address)) return n.address; } catch {}
  try { return JSON.parse(execFileSync("termux-wifi-connectioninfo", { timeout: 15000 })).ip; } catch {}
  return "<phone-ip>";
}
const links = (id) => `Internet: ${publicUrl ? `${publicUrl}/${id}/` : "not ready (try /list in a minute)"}\nHome Wi-Fi: http://${lanIp()}:${PORT}/${id}/`;

async function handle(m) {
  if (!m || String(m.chat.id) !== String(chat)) return; // only you
  const d = m.document, [cmd, arg] = (m.text || "").split(/\s+/);
  if (d) {
    if (!/\.html?$/i.test(d.file_name || "")) return say("Send an .html file.");
    if (d.file_size > 20 * 1024 * 1024) return say("Too big. The limit is 20 MB.");
    const f = await api("getFile", { file_id: d.file_id });
    const r = await fetch(`${API}/file/bot${token}/${f.file_path}`, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`download failed (${r.status})`);
    const id = crypto.randomBytes(5).toString("hex");
    const data = Buffer.from(await r.arrayBuffer());
    fs.mkdirSync(path.join(SITES, id));
    fs.writeFileSync(path.join(SITES, id, "index.html"), data);
    fs.writeFileSync(path.join(SITES, id, "name.txt"), d.file_name);
    return say(`✅ Hosted ${d.file_name}\nID: ${id}\n\n${links(id)}`);
  }
  if (cmd === "/list") {
    const ids = fs.readdirSync(SITES).filter((i) => /^[0-9a-f]{10}$/.test(i));
    if (!ids.length) return say("No pages yet. Send me an .html file.");
    for (const i of ids) await say(`${fs.readFileSync(path.join(SITES, i, "name.txt"), "utf8")}\nID: ${i}\n${links(i)}`);
    return;
  }
  if (cmd === "/delete") {
    if (!/^[0-9a-f]{10}$/.test(arg || "") || !fs.existsSync(path.join(SITES, arg))) return say("Usage: /delete <id>  (see /list)");
    fs.rmSync(path.join(SITES, arg), { recursive: true });
    return say("🗑️ Deleted.");
  }
  return say("Send me an .html file, or use /list or /delete <id>.");
}

function tunnel() {
  const p = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${PORT}`]);
  const read = (b) => { const u = String(b).match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/); if (u) { publicUrl = u[0]; console.log("public:", publicUrl); } };
  p.stdout.on("data", read); p.stderr.on("data", read);
  p.on("error", (e) => console.log("cloudflared:", e.message));
  p.on("close", () => { publicUrl = ""; setTimeout(tunnel, 30000); });
  process.once("exit", () => p.kill());
}
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));

async function poll() {
  for (;;) {
    try {
      for (const u of await api("getUpdates", { offset: state.offset, timeout: 30 })) {
        state.offset = u.update_id + 1; fs.writeFileSync(STATE, JSON.stringify(state));
        await handle(u.message).catch(async (e) => { console.log(e.message); await say("✗ Failed: " + e.message).catch(() => {}); });
      }
    } catch (e) { console.log("poll:", e.message); await wait(10000); }
  }
}

http.createServer((req, res) => {
  const m = /^\/([0-9a-f]{10})\/?(\?.*)?$/.exec(req.url);
  const file = m && path.join(SITES, m[1], "index.html");
  if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, "0.0.0.0", () => { tunnel(); poll(); }); // a second copy fails here and exits
