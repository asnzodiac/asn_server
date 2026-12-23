#!/usr/bin/env node
// ASN Telegram bot: control the server with buttons, and (if hosting is on) send an .html file to get a link.
// Only the chat saved in config.json is obeyed. There is deliberately no "run any command" feature.
import fs from "node:fs"; import http from "node:http"; import os from "node:os"; import path from "node:path";
import crypto from "node:crypto"; import { spawn, execFile, execFileSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const SITES = path.join(os.homedir(), "sites"), STATE = path.join(DIR, "host-state.json"), CFG = path.join(DIR, "config.json");
const HOST_ON = path.join(DIR, "host.on"), MOVIES_OFF = path.join(DIR, "movies.off");
const PORT = 8091;
const readCfg = () => JSON.parse(fs.readFileSync(CFG, "utf8"));
const { token, chat } = readCfg().telegram || {};
if (!token || !chat) { console.log("Run 'asn telegram' first."); process.exit(1); }
const API = process.env.TG_API || "https://api.telegram.org";
let publicUrl = "", tun = null, portBusy = false, state = { offset: 0 }, asking = null;
try { state = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch {}
const saveState = () => fs.writeFileSync(STATE, JSON.stringify(state));
fs.mkdirSync(SITES, { recursive: true });

const JOBS = { psc: "PSC alert", watch: "Page watch", price: "Price drop", morning: "Morning report", reminders: "Reminders", net: "Internet report", heat: "Heat guard" };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, body) {
  const r = await fetch(`${API}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description);
  return j.result;
}
// rows = [[["Label", "data"], ...], ...]
const say = (text, rows) => api("sendMessage", { chat_id: chat, text: String(text).slice(0, 4000), disable_web_page_preview: true,
  ...(rows && { reply_markup: { inline_keyboard: rows.map((r) => r.map(([t, d]) => ({ text: t, callback_data: d }))) } }) });
const BACK = [["⬅️ Menu", "menu"]];
const pairs = (list) => list.reduce((out, x, i) => (i % 2 ? out[out.length - 1].push(x) : out.push([x]), out), []);
const exec = (cmd, args, ms = 120000) => new Promise((ok) => execFile(cmd, args, { cwd: DIR, timeout: ms }, (err, out, e) => ok({ err, out: `${out}${e}`.trim() })));

function lanIp() {
  try { for (const n of Object.values(os.networkInterfaces()).flat()) if (n.family === "IPv4" && !n.internal && /^(192\.168|10\.|172\.)/.test(n.address)) return n.address; } catch {}
  try { return JSON.parse(execFileSync("termux-wifi-connectioninfo", { timeout: 15000 })).ip; } catch {}
  return "<phone-ip>";
}
const links = (id) => `Internet: ${publicUrl ? `${publicUrl}/${id}/` : "not ready (try the Pages button in a minute)"}\nHome Wi-Fi: http://${lanIp()}:${PORT}/${id}/`;
const alive = (name) => { try { process.kill(Number(fs.readFileSync(path.join(DIR, name + ".pid"), "utf8")), 0); return true; } catch { return false; } };

// --- menus --------------------------------------------------------------------------------------
const menu = () => say("ASN Server: what do you want to do?", [
  [["📊 Status", "status"], ["📜 Logs", "logs"]],
  [["▶️ Run a job", "tests"], ["🔀 On / Off", "toggles"]],
  [["📋 Reminders", "list:reminders"], ["🔔 Watched pages", "list:watch"]],
  [["🏷️ Price alerts", "list:price"], ["🌐 Hosted pages", "pages"]],
  [["🔄 Restart server", "restart"]],
]);

async function status() {
  const c = readCfg(), b = await exec("termux-battery-status", [], 20000);
  let bat = "not available";
  try { const j = JSON.parse(b.out); bat = `${j.percentage}% · ${j.temperature}°C · ${j.health}`; } catch {}
  const on = Object.keys(JOBS).filter((k) => c[k]?.on).map((k) => JOBS[k]);
  return say(`📊 Status\nJobs: ${alive("jobs") ? "✅ running" : "❌ stopped"}\nMovies: ${fs.existsSync(MOVIES_OFF) ? "○ off" : alive("movies") ? `✅ http://${lanIp()}:8090` : "❌ stopped"}\nHosting: ${fs.existsSync(HOST_ON) ? "✅ on" : "○ off"}\nBattery: ${bat}\nSwitched on: ${on.join(", ") || "none"}`, [BACK]);
}

function logs() {
  let t = "No log yet.";
  try { t = fs.readFileSync(path.join(DIR, "asn.log"), "utf8").trim().split("\n").slice(-25).join("\n").slice(-3500); } catch {}
  return say("📜 Latest log\n" + t, [[["🔄 Refresh", "logs"]], BACK]);
}

async function test(job) {
  if (!JOBS[job]) return say("Unknown job.", [BACK]);
  await say(`⏳ Running ${JOBS[job]}…`);
  const r = await exec("node", ["asn.mjs", "test", job]);
  return say(`▶️ ${JOBS[job]}\n${r.out || (r.err ? r.err.message : "Done, nothing to report.")}`, [BACK]);
}

function toggles() {
  const c = readCfg(), mark = (on) => (on ? "✅ " : "○ ");
  const list = Object.entries(JOBS).map(([k, label]) => [mark(c[k]?.on) + label, "toggle:" + k]);
  list.push([mark(!fs.existsSync(MOVIES_OFF)) + "Movies page", "toggle:movies"], [mark(fs.existsSync(HOST_ON)) + "Hosting", "toggle:hosting"]);
  return say("Tap to switch on (✅) or off (○):", [...pairs(list), BACK]);
}

// change config.json safely, then restart only the jobs so they read it
async function change(fn) {
  const c = readCfg(); fn(c);
  fs.writeFileSync(CFG + ".tmp", JSON.stringify(c, null, 2) + "\n"); fs.renameSync(CFG + ".tmp", CFG);
  await exec("bash", ["-c", "bash ./asn.sh jobs >/dev/null 2>&1"]);
}

async function set(name, on) {
  if (name === "movies") {
    if (on) fs.rmSync(MOVIES_OFF, { force: true }); else fs.writeFileSync(MOVIES_OFF, "");
    await exec("bash", ["-c", "bash ./asn.sh movies >/dev/null 2>&1"]);
  } else if (name === "hosting") {
    if (on) { fs.writeFileSync(HOST_ON, ""); tunnel(); } else { fs.rmSync(HOST_ON, { force: true }); tun?.kill(); }
  } else if (JOBS[name]) await change((c) => { c[name] = { ...c[name], on }; });
  else return say("Unknown name. Use the On / Off button.", [BACK]);
  return toggles();
}

// --- lists you can add to and delete from -------------------------------------------------------
const LISTS = {
  reminders: { title: "📋 Reminders", key: "items", show: (x) => `${x.date || "Every month on " + x.monthly_day}: ${x.text}`,
    ask: "Send the date and the text.\nOne date:  2027-03-31 Car insurance\nEvery month:  10 Electricity bill" },
  watch: { title: "🔔 Watched pages", key: "pages", show: (x) => `${x.name}\n${x.url}`, ask: "Send a name and the link.\nExample:  University results https://example.com/results" },
  price: { title: "🏷️ Price alerts", key: "items", show: (x) => `${x.name}: below ₹${x.below}\n${x.url}`, ask: "Send the link, your target price and a name.\nExample:  https://example.com/item 1500 Headphones" },
};
// identify an item by its content, so an old Delete button can't remove the wrong one
const hash = (x) => crypto.createHash("sha1").update(JSON.stringify(x)).digest("hex").slice(0, 8);

function showList(kind) {
  const L = LISTS[kind], items = readCfg()[kind]?.[L.key] || [];
  return say(`${L.title}\n\n${items.map((x, i) => `${i + 1}. ${L.show(x)}`).join("\n\n") || "Nothing yet."}`, [
    [["➕ Add", "add:" + kind]],
    ...pairs(items.map((x, i) => [`🗑️ Delete ${i + 1}`, `del:${kind}:${hash(x)}`])),
    BACK,
  ]);
}

function parse(kind, text) {
  if (kind === "reminders") {
    const m = /^(\d{4}-\d{2}-\d{2}|\d{1,2})\s+(.+)$/s.exec(text);
    if (!m) return null;
    if (m[1].includes("-")) { const d = new Date(m[1] + "T00:00:00Z"); return !isNaN(d) && d.toISOString().startsWith(m[1]) ? { date: m[1], text: m[2] } : null; }
    return +m[1] >= 1 && +m[1] <= 31 ? { monthly_day: +m[1], text: m[2] } : null;
  }
  if (kind === "watch") {
    const m = /^(.+?)\s+(https?:\/\/\S+)$/s.exec(text);
    return m ? { name: m[1], url: m[2] } : null;
  }
  const m = /^(https?:\/\/\S+)\s+₹?([\d,]+)(?:\s+(.+))?$/s.exec(text);
  return m ? { name: m[3] || new URL(m[1]).hostname, url: m[1], below: Number(m[2].replace(/,/g, "")) } : null;
}

async function add(kind, text) {
  let item = null;
  try { item = parse(kind, text); } catch {}
  if (!item) { asking = kind; return say("✗ I couldn't read that.\n" + LISTS[kind].ask, [[["Cancel", "menu"]]]); }
  const key = LISTS[kind].key;
  await change((c) => {
    // the sample entries from the example file are dropped when you add your first real one
    const items = (c[kind]?.[key] || []).filter((x) => !String(x.url).startsWith("https://example.com/"));
    c[kind] = { ...c[kind], on: true, [key]: [...items, item] };
  });
  return showList(kind);
}

async function remove(kind, id) {
  const key = LISTS[kind].key;
  await change((c) => { c[kind][key] = (c[kind][key] || []).filter((x) => hash(x) !== id); });
  return showList(kind);
}

async function pages() {
  if (!fs.existsSync(HOST_ON)) return say("Hosting is off.", [[["Turn hosting on", "set:hosting:on"]], BACK]);
  const ids = fs.readdirSync(SITES).filter((i) => /^[0-9a-f]{10}$/.test(i));
  if (!ids.length) return say("No pages yet. Send me an .html file.", [BACK]);
  for (const i of ids) await say(`${fs.readFileSync(path.join(SITES, i, "name.txt"), "utf8")}\nID: ${i}\n${links(i)}`, [[["🗑️ Delete", "delpage:" + i]]]);
  return say(`${ids.length} page(s).`, [BACK]);
}

function delPage(id) {
  if (!/^[0-9a-f]{10}$/.test(id || "") || !fs.existsSync(path.join(SITES, id))) return say("Page not found.", [BACK]);
  fs.rmSync(path.join(SITES, id), { recursive: true });
  return say("🗑️ Deleted.", [BACK]);
}

function restart() {
  state.restarted = true; saveState();
  // detached, so it survives while this bot is stopped and started again
  spawn("bash", [path.join(DIR, "asn.sh"), "restart"], { detached: true, stdio: "ignore" }).unref();
}

async function upload(d) {
  if (!fs.existsSync(HOST_ON)) return say("Hosting is off. Turn it on, then send the file again.", [[["Turn hosting on", "set:hosting:on"]]]);
  if (portBusy) return say(`Port ${PORT} is used by another program. Restart Termux and try again.`);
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
  return say(`✅ Hosted ${d.file_name}\nID: ${id}\n\n${links(id)}`, [[["🗑️ Delete", "delpage:" + id]], BACK]);
}

// --- incoming messages and button taps ----------------------------------------------------------
function button(data) {
  asking = null;
  const [a, b, c] = data.split(":");
  if (a === "status") return status();
  if (a === "logs") return logs();
  if (a === "tests") return say("Which job should run now?", [...pairs(Object.entries(JOBS).map(([k, v]) => [v, "test:" + k])), BACK]);
  if (a === "test") return test(b);
  if (a === "toggles") return toggles();
  if (a === "toggle") return set(b, b === "movies" ? fs.existsSync(MOVIES_OFF) : b === "hosting" ? !fs.existsSync(HOST_ON) : !readCfg()[b]?.on);
  if (a === "set") return set(b, c === "on");
  if (a === "list" && LISTS[b]) return showList(b);
  if (a === "add" && LISTS[b]) { asking = b; return say(LISTS[b].ask, [[["Cancel", "menu"]]]); }
  if (a === "del" && LISTS[b]) return remove(b, c);
  if (a === "pages") return pages();
  if (a === "delpage") return delPage(b);
  if (a === "restart") return say("Restart the whole server?", [[["Yes, restart", "restart2"], ["No", "menu"]]]);
  if (a === "restart2") return say("🔄 Restarting…").then(restart);
  return menu();
}

function command(text) {
  const [, cmd, rest = ""] = /^\/(\w+)(?:@\w+)?\s*([\s\S]*)$/.exec(text) || [];
  const kind = { remind: "reminders", watch: "watch", price: "price" }[cmd];
  if (kind) { asking = null; return rest ? add(kind, rest.trim()) : showList(kind); }
  if (cmd === "status" || cmd === "logs") return button(cmd);
  if (cmd === "test") return button(rest ? "test:" + rest.trim() : "tests");
  if (cmd === "on" || cmd === "off") return rest ? set(rest.trim(), cmd === "on") : toggles();
  if (cmd === "list") return pages();
  if (cmd === "delete") return delPage(rest.trim());
  if (cmd === "restart") return button("restart");
  if (!cmd && asking) { const k = asking; asking = null; return add(k, text.trim()); }
  asking = null;
  return menu();
}

async function handle(u) {
  const q = u.callback_query, m = q ? q.message : u.message;
  if (!m || String(m.chat.id) !== String(chat)) return; // only you
  if (q) { await api("answerCallbackQuery", { callback_query_id: q.id }).catch(() => {}); return button(q.data || ""); }
  if (m.document) return upload(m.document);
  if (m.text) return command(m.text);
}

// --- hosting ------------------------------------------------------------------------------------
function tunnel() {
  if (tun || portBusy || !fs.existsSync(HOST_ON)) return;
  const p = (tun = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${PORT}`]));
  const read = (b) => { const u = String(b).match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/); if (u) { publicUrl = u[0]; console.log("public:", publicUrl); } };
  p.stdout.on("data", read); p.stderr.on("data", read);
  p.on("error", (e) => { console.log("cloudflared:", e.message); say("Internet links need cloudflared. In Termux run: pkg install cloudflared").catch(() => {}); });
  p.on("close", () => { tun = null; publicUrl = ""; setTimeout(tunnel, 30000); });
}
process.on("exit", () => tun?.kill());
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));

async function poll() {
  api("setMyCommands", { commands: [{ command: "menu", description: "Show the buttons" }, { command: "status", description: "Server status" }] }).catch(() => {});
  if (state.restarted) { delete state.restarted; saveState(); say("✅ Server restarted.", [BACK]).catch(() => {}); }
  for (;;) {
    try {
      for (const u of await api("getUpdates", { offset: state.offset, timeout: 30, allowed_updates: ["message", "callback_query"] })) {
        state.offset = u.update_id + 1; saveState();
        await handle(u).catch(async (e) => { console.log(e.message); await say("✗ Failed: " + e.message).catch(() => {}); });
      }
    } catch (e) { console.log("poll:", e.message); await wait(10000); }
  }
}

const server = http.createServer((req, res) => {
  const m = /^\/([0-9a-f]{10})\/?(\?.*)?$/.exec(req.url);
  const file = m && path.join(SITES, m[1], "index.html");
  if (!file || !fs.existsSync(HOST_ON) || !fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  fs.createReadStream(file).pipe(res);
});
// a busy port must not take the buttons down with it
server.on("error", (e) => { portBusy = true; console.log("hosting:", e.message); });
server.listen(PORT, "0.0.0.0", tunnel);
poll();
