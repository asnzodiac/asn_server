#!/usr/bin/env node
// ASN Server: small jobs for an old Android phone (Termux + Node 18+). No extra packages.
//   node asn.mjs            run all jobs that are "on" in config.json, forever
//   node asn.mjs test <job> run one job once and print what it would send (psc, watch, price, morning, reminders, net, heat)
//   node asn.mjs send "hi"  send a test Telegram message
//   node asn.mjs telegram   connect your Telegram bot: paste the token, send "hi" to the bot, chat id is found and saved
// Messages go to Telegram when config.telegram has a bot token + chat id; otherwise they are only printed/logged.
import fs from "node:fs";
import net from "node:net";
import { execFile } from "node:child_process";

const DIR = new URL(".", import.meta.url).pathname;
const CFG_FILE = DIR + "config.json", STATE_FILE = DIR + "state.json", LOG_FILE = DIR + "asn.log";
const cfg = JSON.parse(fs.readFileSync(fs.existsSync(CFG_FILE) ? CFG_FILE : DIR + "config.example.json", "utf8"));
let state = {};
try { state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch {} // missing or half-written (power cut): start fresh
// write to a temp file first, so a power cut can't leave a broken state file
const save = () => { if (TEST) return; // a test run must not use up a new alert
  fs.writeFileSync(STATE_FILE + ".tmp", JSON.stringify(state, null, 1)); fs.renameSync(STATE_FILE + ".tmp", STATE_FILE); };
const UA = "Mozilla/5.0 (Linux; Android 11) ASNServer/1.0";
let TEST = false, paused = state.heatLevel === "stop"; // stay paused across a restart

function log(...a) {
  const line = `${new Date().toLocaleString("en-IN", { hour12: false })}  ${a.join(" ")}`;
  console.log(line);
  if (TEST) return;
  // keep the log small on old phones: past 1 MB, move it aside and start again
  try { if (fs.statSync(LOG_FILE).size > 1e6) fs.renameSync(LOG_FILE, LOG_FILE + ".old"); } catch {}
  fs.appendFileSync(LOG_FILE, line + "\n");
}

async function send(text) {
  const { token, chat } = cfg.telegram || {};
  if (TEST || !token || !chat) { log("MESSAGE (not sent" + (TEST ? ", test" : ", no Telegram set") + "):\n" + text); return; }
  // up to 4 tries (a short network blip must not lose an alert); a 4xx from Telegram (wrong token/chat) is not retried
  for (let i = 1; i <= 4; i++) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(20000),
      });
      if (r.ok) { log("sent:", text.split("\n")[0]); return; }
      log("Telegram error", r.status, (await r.text()).slice(0, 200));
      if (r.status < 500 && r.status !== 429) return;
    } catch (e) { log(`Telegram failed (try ${i}/4):`, e.message); }
    if (i < 4) await new Promise((ok) => setTimeout(ok, i * 15000));
  }
  log("Telegram: gave up on this message");
}

async function get(url) {
  const r = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.text();
}
const clean = (s) => s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&#x20b9;|&#8377;/gi, "₹").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

// Items on a page: table rows if the page has a table, else link texts. Each item = { text, link }.
function items(html, base) {
  let rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  if (rows.length < 3) rows = [...html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)].map((m) => m[0]);
  return rows.map((r) => {
    const href = (r.match(/href="([^"#]+)"/i) || [])[1];
    return { text: clean(r), link: href ? new URL(href, base).href : base };
  }).filter((x) => x.text.length > 8 && !/^title\b/i.test(x.text));
}

// --- jobs ---------------------------------------------------------------------------------------
async function watchPage(w, key) {
  const html = await get(w.url);
  const now = items(html, w.url);
  if (!now.length) { log(`${w.name}: no items found (page changed or blocked?)`); return; } // keep the old list
  const seen = state[key];
  const fresh = seen ? now.filter((x) => !seen.includes(x.text)) : [];
  state[key] = now.map((x) => x.text).slice(0, 300); save();
  if (!seen) { log(`${w.name}: first look, ${now.length} items saved (no message the first time)`); if (TEST) log("newest:", now[0]?.text || "-"); return; }
  if (!fresh.length) { log(`${w.name}: nothing new`); return; }
  await send(`🔔 ${w.name}: ${fresh.length} new\n\n` + fresh.slice(0, 5).map((x) => `• ${x.text.slice(0, 180)}\n${x.link}`).join("\n\n"));
}
const psc = () => watchPage({ name: "Kerala PSC", url: cfg.psc.url }, "psc");
const watch = async () => { for (const w of cfg.watch.pages || []) await watchPage(w, "watch:" + w.url).catch((e) => log(w.name, "error:", e.message)); };

async function price() {
  for (const p of cfg.price.items || []) {
    try {
      const html = await get(p.url);
      if (/captcha|robot check|not a robot|unusual traffic/i.test(html)) { log(`${p.name}: the shop blocked the check (robot/captcha page). Try another shop or a price-tracker page.`); continue; }
      // "raw": true matches the pattern on the page's HTML (e.g. a price class); otherwise on its plain text.
      const m = (p.raw ? html : clean(html)).match(new RegExp(p.pattern || "₹\\s?([\\d,]+)"));
      if (!m) { log(`${p.name}: price not found on the page (the shop may block checks, or change "pattern")`); continue; }
      const val = Number(m[1].replace(/,/g, "")), key = "price:" + p.url, last = state[key];
      state[key] = val; save();
      log(`${p.name}: ₹${val.toLocaleString("en-IN")}`);
      if (val <= p.below && (last === undefined || last > p.below || val < last))
        await send(`🏷️ Price drop: ${p.name}\nNow ₹${val.toLocaleString("en-IN")} (your target ₹${p.below.toLocaleString("en-IN")})\n${p.url}`);
    } catch (e) { log(p.name, "error:", e.message); }
  }
}

async function morning() {
  const m = cfg.morning, out = [`☀️ Good morning! ${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" })}`];
  try {
    const w = JSON.parse(await get(`https://api.open-meteo.com/v1/forecast?latitude=${m.lat}&longitude=${m.lon}&daily=precipitation_probability_max,temperature_2m_max&timezone=Asia%2FKolkata&forecast_days=1`));
    const rain = w.daily.precipitation_probability_max[0], hot = w.daily.temperature_2m_max[0];
    out.push(`🌦️ ${m.place}: rain chance ${rain}%${rain >= 60 ? " (take an umbrella!)" : ""}, max ${Math.round(hot)}°C`);
  } catch (e) { out.push("🌦️ weather: not available today"); log("weather error:", e.message); }
  if (m.gold) {
    try {
      // the first kit pattern matched the site's top ticker (not Kerala's rate): swap it for the Kerala table row
      const pat = !m.gold_pattern || m.gold_pattern === "22k Gold ₹ ?([\\d,]+)" ? "22K Gold /g ₹ ?([\\d,]+)" : m.gold_pattern;
      const g = clean(await get(m.gold_url)).match(new RegExp(pat));
      out.push(g ? `🪙 Gold 22K: ₹${g[1]} per gram` : "🪙 gold rate: not found on the page today");
    } catch (e) { out.push("🪙 gold rate: not available today"); log("gold error:", e.message); }
  }
  await send(out.join("\n"));
}

async function reminders() {
  const r = cfg.reminders, today = new Date(); today.setHours(0, 0, 0, 0);
  const due = [];
  for (const it of r.items || []) {
    let d;
    if (it.date) d = new Date(it.date + "T00:00:00");
    else if (it.monthly_day) {
      // day 29-31 falls on the last day of shorter months
      const on = (mo) => new Date(today.getFullYear(), mo, Math.min(it.monthly_day, new Date(today.getFullYear(), mo + 1, 0).getDate()));
      d = on(today.getMonth()); if (d < today) d = on(today.getMonth() + 1);
    }
    if (!d) continue;
    const days = Math.round((d - today) / 864e5);
    if (days === 0) due.push(`❗ TODAY: ${it.text}`);
    else if (days > 0 && days <= (r.days_before ?? 2)) due.push(`⏰ In ${days} day${days > 1 ? "s" : ""}: ${it.text}`);
  }
  if (due.length) await send("📋 Reminders\n" + due.join("\n")); else log("reminders: nothing due");
}

function online() {
  const try1 = (host, port) => new Promise((ok) => {
    const s = net.connect({ host, port, timeout: 5000 }, () => { s.destroy(); ok(true); });
    s.on("error", () => ok(false)); s.on("timeout", () => { s.destroy(); ok(false); });
  });
  return Promise.all([try1("1.1.1.1", 443), try1("8.8.8.8", 53)]).then((r) => r.some(Boolean));
}
async function netJob() {
  const up = await online(), t = new Date();
  if (TEST) { log("internet:", up ? "UP" : "DOWN"); return; }
  if (!up && !state.netDownSince) { state.netDownSince = t.toISOString(); save(); log("internet DOWN"); }
  if (up && state.netDownSince) {
    const from = new Date(state.netDownSince), mins = Math.round((t - from) / 60000);
    delete state.netDownSince; save();
    const f = (d) => d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    log(`internet back after ${mins} min`);
    if (mins >= (cfg.net.min_minutes ?? 2)) await send(`📶 Home internet was down ${f(from)} – ${f(t)} (${mins} min)`);
  }
}

function battery() {
  return new Promise((ok) => execFile("termux-battery-status", { timeout: 30000 }, (err, out) => {
    if (err) return ok(null);
    try { ok(JSON.parse(out)); } catch { ok(null); }
  }));
}
async function heat() {
  const h = cfg.heat, b = await battery();
  if (!b) { log("heat guard: can't read the battery (install the Termux:API app + 'pkg install termux-api', open the app once)"); return; }
  const t = b.temperature, bad = /OVERHEAT|DEAD|OVER_VOLTAGE|UNSPECIFIED_FAILURE/.test(b.health);
  state.battery = { temp: t, health: b.health, pct: b.percentage, at: new Date().toISOString() }; save();
  log(`battery ${t}°C ${b.health} ${b.percentage}% ${b.status}`);
  if (TEST) return;
  const level = bad || t >= h.stop ? "stop" : t >= h.pause ? "pause" : t >= h.warn ? "warn" : "ok";
  if (level === state.heatLevel) return;
  state.heatLevel = level; save();
  if (level === "ok") { if (paused) { paused = false; await send(`✅ Phone cooled down (${t}°C). Jobs running again.`); } return; }
  if (level === "warn") await send(`🌡️ Phone is getting warm: ${t}°C. Keep it somewhere airy, out of the sun, case off.`);
  if (level === "pause" || level === "stop") {
    for (const p of h.heavy || []) execFile("pkill", ["-x", p], () => {});
    if (level === "pause") await send(`🔥 Phone is hot: ${t}°C. Heavy jobs (${(h.heavy || []).join(", ") || "none"}) stopped.`);
    else { paused = true; await send(`🛑 Phone too hot (${t}°C, battery ${b.health}). All jobs paused. Unplug it and check the phone. If the battery looks swollen, stop using it.`); }
  }
}

const JOBS = { psc, watch, price, morning, reminders, net: netJob, heat };

// --- runner -------------------------------------------------------------------------------------
async function run(name) {
  if (paused && name !== "heat") return;
  try { await JOBS[name](); } catch (e) { log(name, "error:", e.message); }
}
const [cmd, arg] = process.argv.slice(2);
if (cmd === "test") {
  TEST = true;
  if (!JOBS[arg]) { console.log("jobs:", Object.keys(JOBS).join(", ")); process.exit(1); }
  await run(arg);
} else if (cmd === "telegram") {
  const api = async (token, method, q = "") => {
    for (let i = 1; i <= 3; i++) {
      try { return await (await fetch(`https://api.telegram.org/bot${token}/${method}${q}`, { signal: AbortSignal.timeout(40000) })).json(); }
      catch (e) { if (i === 3) throw e; await new Promise((ok) => setTimeout(ok, 5000)); }
    }
  };
  let token = (arg || "").trim();
  if (!token && !process.stdin.isTTY) token = fs.readFileSync(0, "utf8").trim(); // piped in
  if (!token) {
    const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin, output: process.stdout });
    token = (await rl.question("Paste your bot token from @BotFather (long-press → Paste), then Enter:\n> ")).trim();
    rl.close();
  }
  if (!/^\d+:[\w-]{30,}$/.test(token)) { console.log("✗ That doesn't look like a bot token (it looks like 1234567890:AAH...). Copy it again from @BotFather."); process.exit(1); }
  let me;
  try { me = await api(token, "getMe"); } catch (e) { console.log("✗ Can't reach Telegram:", e.message, "\n  Check the internet and try again."); process.exit(1); }
  if (!me.ok) { console.log("✗ Telegram says this token is wrong or revoked. Copy it again from @BotFather (or /token there)."); process.exit(1); }
  console.log(`✓ Bot found: @${me.result.username}\n\nNow in Telegram open  https://t.me/${me.result.username}  → tap START → send  hi\nWaiting for your message (up to 3 minutes)…`);
  let chat = null; const until = Date.now() + 180000;
  while (!chat && Date.now() < until) {
    let u; try { u = await api(token, "getUpdates", "?timeout=25"); } catch { continue; }
    if (u && !u.ok && u.error_code === 409) { console.log("✗ This bot is already connected to a webhook/other program. Make a new bot in @BotFather for the asn server."); process.exit(1); }
    const msgs = (u?.result || []).map((x) => x.message).filter((m) => m?.chat?.type === "private");
    if (msgs.length) chat = msgs[msgs.length - 1].chat;
  }
  if (!chat) { console.log("✗ No message came in 3 minutes. Send  hi  to your bot, then run  asn telegram  again."); process.exit(1); }
  cfg.telegram = { token, chat: String(chat.id) };
  fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2) + "\n");
  console.log(`✓ Got your chat (${chat.first_name || "you"}). Saved in config.json.`);
  await send("✅ ASN server is connected! Alerts will come here.");
  console.log("✓ Test message sent. Check Telegram.");
} else if (cmd === "send") {
  await send(arg || "Hello from your asn server 👋");
} else {
  const j = cfg;
  log("asn server started. Jobs:", Object.keys(JOBS).filter((k) => (k === "net" ? j.net : j[k])?.on).join(", ") || "none");
  const every = (name, min) => { run(name); setInterval(() => run(name), min * 60000); };
  const daily = (name, hhmm) => setInterval(() => {
    const n = new Date(), key = "daily_" + name, today = n.toDateString();
    const [h, m] = hhmm.split(":").map(Number);
    if (state[key] !== today && (n.getHours() > h || (n.getHours() === h && n.getMinutes() >= m))) { state[key] = today; save(); run(name); }
  }, 30000);
  if (j.psc?.on) every("psc", j.psc.every_min || 30);
  if (j.watch?.on) every("watch", j.watch.every_min || 60);
  if (j.price?.on) every("price", j.price.every_min || 60);
  if (j.morning?.on) daily("morning", j.morning.time || "07:00");
  if (j.reminders?.on) daily("reminders", j.reminders.time || "09:00");
  if (j.net?.on) every("net", (j.net.every_sec || 60) / 60);
  if (j.heat?.on) every("heat", j.heat.every_min || 5);
}
