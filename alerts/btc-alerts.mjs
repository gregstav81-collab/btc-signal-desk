#!/usr/bin/env node
// BTC Signal Desk: background phone alerts.
//
// Runs the exact same signal engine as the web page (it loads the engine code
// from the live page), checks every closed bar, and pushes BUY/SELL signals and
// London/NY open heads-ups to your phone via ntfy (free app) and/or Telegram.
//
//   NTFY_TOPIC=your-secret-topic node btc-alerts.mjs
//
// Options (environment variables):
//   NTFY_TOPIC   ntfy topic your phone is subscribed to (keep it hard to guess)
//   NTFY_SERVER  default https://ntfy.sh
//   TG_TOKEN     Telegram bot token (optional, from @BotFather)
//   TG_CHAT      Telegram chat id   (optional)
//   TFS          timeframes to watch, default "15m" (e.g. "15m,1h")
//   THR          signal threshold, default 45 (same as the page)
//   LEAN         "1" = also alert when the score crosses half the threshold
//   SESSIONS     "0" = no London/NY open heads-ups (default on)
//   MOVES        "0" = no big-move alerts (default on: ±1.5% in 15 min or ±2.5% in 1 hour)
//   HEADSUP_MIN  minutes before an open to send the heads-up (default 5).
//                Values over 5 use a 60-minute window (hourly runs: exactly one heads-up per open)
//   ONCE         "1" = check once and exit (for scheduled runs). With an ntfy topic,
//                pushes are de-duplicated against the topic's recent history, so
//                frequent runs never repeat the same alert.
//   DRY          "1" = print alerts instead of sending them
//   PAGE         page to load the engine from (default the GitHub Pages site)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PAGE = process.env.PAGE || 'https://gregstav81-collab.github.io/btc-signal-desk/';
const TOPIC = (process.env.NTFY_TOPIC || '').trim();
const SERVER = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
const TG_TOKEN = process.env.TG_TOKEN || '';
const TG_CHAT = process.env.TG_CHAT || '';
const TFS = (process.env.TFS || '15m').split(',').map(s => s.trim()).filter(Boolean);
const THR = Number(process.env.THR || 45);
const LEAN = process.env.LEAN === '1';
const SESSIONS = process.env.SESSIONS !== '0';
const MOVES = process.env.MOVES !== '0';
const HEADSUP = Number(process.env.HEADSUP_MIN || 5);
const HEADSUP_FROM = HEADSUP > 5 ? HEADSUP - 60 : 0;
const ONCE = process.env.ONCE === '1';
const DRY = process.env.DRY === '1' || (!TOPIC && !(TG_TOKEN && TG_CHAT));
const FAST_TF = TFS.slice().sort((a, b) => ({ '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 }[a] || 1e9) - ({ '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 }[b] || 1e9))[0];
const STATE_FILE = path.join(os.homedir(), '.btc-signal-desk-alerts.json');

const log = (...a) => console.log(new Date().toLocaleTimeString([], { hour12: false }), ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error('Node 18 or newer is required (built-in fetch). Install from https://nodejs.org');
  process.exit(1);
}

// ---------- engine (loaded from the page so signals always match) ----------
let E = null, engineLoadedAt = 0;
async function loadEngine() {
  let html = null;
  try {
    const r = await fetch(PAGE + (PAGE.includes('?') ? '&' : '?') + 't=' + Date.now());
    if (!r.ok) throw new Error('HTTP ' + r.status);
    html = await r.text();
  } catch (e) {
    const local = new URL('../index.html', import.meta.url);
    if (!fs.existsSync(local)) throw new Error('Could not load the page engine: ' + e.message);
    html = fs.readFileSync(local, 'utf8');
    log('Page unreachable, using local index.html');
  }
  const a = html.indexOf('// ---------- config & state ----------');
  const b = html.indexOf('// ---------- charts ----------');
  const p0 = html.indexOf('function planFor(dir){');
  const p1 = p0 >= 0 ? html.indexOf('\n}\n', p0) + 3 : -1;
  if (a < 0 || b < 0 || p0 < 0) throw new Error('Engine markers not found in the page');
  const code = html.slice(a, b) + '\n' + html.slice(p0, p1) +
    '\nreturn {S,cfg,TF,FNAME,compute,loadBTC,loadFX,loadOI,loadPerp,planFor,tzParts,zoned,isWkdDate,getM:()=>M,fP};';
  const eng = new Function('localStorage', 'document', 'window', code)(undefined, undefined, undefined);
  eng.cfg.thr = THR;
  E = eng; engineLoadedAt = Date.now();
  return eng;
}

// ---------- state ----------
let state = { sent: {} };
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); state.sent = state.sent || {}; } catch (e) {}
function remember(key) {
  if (DRY) return;
  state.sent[key] = Date.now();
  const keys = Object.keys(state.sent);
  if (keys.length > 300) keys.sort((x, y) => state.sent[x] - state.sent[y]).slice(0, keys.length - 300).forEach(k => delete state.sent[k]);
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state)); } catch (e) {}
}

// ---------- de-duplication against ntfy history (for ONCE runs) ----------
let recent = null;
async function recentMsgs() {
  if (recent || !TOPIC || DRY) return recent || [];
  try {
    const r = await fetch(`${SERVER}/${encodeURIComponent(TOPIC)}/json?poll=1&since=3h`);
    const t = await r.text();
    recent = t.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
      .filter(m => m && m.event === 'message').map(m => ({ title: m.title || '', message: m.message || '', time: m.time || 0 }));
  } catch (e) { recent = []; }
  return recent;
}
async function alreadySent(titleStart, bodyHas, maxAgeSec) {
  const list = await recentMsgs(), now = Date.now() / 1000;
  return list.some(m => m.title.startsWith(titleStart) && (!bodyHas || m.message.includes(bodyHas)) && (!maxAgeSec || now - m.time <= maxAgeSec));
}

// ---------- push ----------
async function push({ title, body, tags = [], priority = 3 }) {
  if (DRY) { log('[DRY]', title, '\n' + body); return; }
  const jobs = [];
  if (TOPIC) {
    // JSON publish keeps UTF-8 titles intact (header titles mangle characters like "·")
    jobs.push(fetch(SERVER, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: TOPIC, title, message: body, tags, priority, click: PAGE }),
    }).then(r => { if (!r.ok) throw new Error('ntfy HTTP ' + r.status); }));
  }
  if (TG_TOKEN && TG_CHAT) {
    jobs.push(fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TG_CHAT, text: `${title}\n${body}\n${PAGE}`, disable_web_page_preview: true }),
    }).then(r => { if (!r.ok) throw new Error('Telegram HTTP ' + r.status); }));
  }
  const res = await Promise.allSettled(jobs);
  for (const r of res) if (r.status === 'rejected') log('Push failed:', r.reason.message);
  log('Sent:', title);
}

// ---------- evaluation ----------
async function evaluate(tf) {
  E.cfg.tf = tf;
  const [bars, fx, oi, perp] = await Promise.all([
    E.loadBTC(tf).catch(() => null), E.loadFX(tf).catch(() => null), E.loadOI(tf), E.loadPerp(tf),
  ]);
  if (!bars || bars.length < 100) throw new Error('BTC data unavailable');
  Object.assign(E.S, { bars, fx, oi, perp });
  E.compute();
  return E.getM();
}

function reasons(M, i, n = 3) {
  const f = M.F[i], w = E.cfg.w, on = E.cfg.on;
  return Object.keys(w).filter(k => on[k])
    .map(k => ({ k, c: w[k] * f[k].s, s: f[k].s, tag: f[k].tag }))
    .sort((a, b) => Math.abs(b.c) - Math.abs(a.c)).slice(0, n)
    .map(x => `${x.s > 0.05 ? '▲' : x.s < -0.05 ? '▼' : '•'} ${E.FNAME[x.k]}: ${x.tag}`).join('\n');
}

function planText(M, dir) {
  const p = E.planFor(dir);
  const rr = Math.abs(p.t1 - p.e) / Math.abs(p.e - p.stop);
  return `Entry ~${E.fP(p.e)} · Stop ${E.fP(p.stop)} · T1 ${E.fP(p.t1)} (${p.t1l}) · T2 ${E.fP(p.t2)} · R:R 1:${rr.toFixed(1)}`;
}

async function checkTf(tf) {
  const M = await evaluate(tf);
  const i = M.n - 2; // last closed bar
  const bar = E.S.bars[i];
  const sc = M.score[i];
  const sig = M.sigs.find(s => s.i === i);
  log(`${tf} closed bar ${new Date(bar.t * 1000).toLocaleTimeString([], { hour12: false })} score ${sc == null ? '—' : Math.round(sc)} · price ${E.fP(bar.c)}${sig ? ' · ' + sig.side : ''}`);
  if (sig) {
    const key = `${tf}|${bar.t}|${sig.side}`;
    const barTag = `${tf} bar closed ${new Date((bar.t + E.TF[tf].sec) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;
    if (!state.sent[key] && !(await alreadySent(`${sig.side} BTC ${tf}`, barTag))) {
      const buy = sig.side === 'BUY';
      await push({
        title: `${sig.side} BTC ${tf} · score ${sc > 0 ? '+' : ''}${Math.round(sc)} · ${E.fP(bar.c)}`,
        body: `${planText(M, buy ? 1 : -1)}\n${reasons(M, i)}\n${barTag}`,
        tags: [buy ? 'green_circle' : 'red_circle', 'chart_with_upwards_trend'],
        priority: 5,
      });
      remember(key);
    }
  } else if (LEAN && sc != null && M.score[i - 1] != null) {
    const half = THR / 2, prev = M.score[i - 1];
    const up = sc >= half && prev < half, dn = sc <= -half && prev > -half;
    if (up || dn) {
      const key = `${tf}|${bar.t}|lean`;
      if (!state.sent[key] && !(await alreadySent(`Lean ${up ? 'long' : 'short'} BTC ${tf} · score ${Math.round(sc)} · ${E.fP(bar.c)}`))) {
        await push({
          title: `Lean ${up ? 'long' : 'short'} BTC ${tf} · score ${Math.round(sc)} · ${E.fP(bar.c)}`,
          body: reasons(M, i), tags: [up ? 'arrow_up' : 'arrow_down'], priority: 3,
        });
        remember(key);
      }
    }
  }
  if (tf === FAST_TF) await checkMove(tf, M);
  return M;
}

// Big moves: alert once an hour per direction when BTC moves ±1.5% in 15 min or ±2.5% in 1 hour,
// whatever the signal score says (crashes and squeezes are worth knowing about on their own).
async function checkMove(tf, M) {
  if (!MOVES) return;
  const bars = E.S.bars, n = bars.length, sec = E.TF[tf].sec, last = bars[n - 1].c;
  const ago = s => bars[Math.max(0, n - 1 - Math.round(s / sec))].c;
  const r15 = last / ago(900) - 1, r60 = last / ago(3600) - 1;
  const hit = Math.abs(r15) >= 0.015 ? ['15 min', r15] : Math.abs(r60) >= 0.025 ? ['1 hour', r60] : null;
  if (!hit) return;
  const dir = hit[1] < 0 ? 'down' : 'up', hour = new Date().toISOString().slice(0, 13);
  const key = `move|${hour}|${dir}`;
  if (state.sent[key] || await alreadySent(`Big move ${dir}`, null, 3600)) return;
  const i = M.n - 1, sc = M.score[i];
  await push({
    title: `Big move ${dir}: BTC ${(hit[1] * 100).toFixed(1)}% in ${hit[0]} · ${E.fP(last)}`,
    body: `Live score ${tf}: ${sc > 0 ? '+' : ''}${Math.round(sc)}\n${reasons(M, i)}`,
    tags: [dir === 'down' ? 'chart_with_downwards_trend' : 'rocket', 'warning'], priority: 4,
  });
  remember(key);
}

// London open 08:00 UK and NY open 09:30 ET, weekdays: heads-up 5 minutes before.
async function checkSessions(lastM) {
  if (!SESSIONS || !E) return;
  const now = Date.now();
  const ld = E.tzParts(now / 1000, 'Europe/London').date;
  if (!E.isWkdDate(ld)) return;
  const [y, m, d] = ld.split('-').map(Number);
  const events = [
    ['London open', E.zoned(y, m, d, 8, 0, 'Europe/London'), 'Fakeout zone: wait for a sweep of the Asia high/low and a reclaim.'],
    ['NY open', E.zoned(y, m, d, 9, 30, 'America/New_York'), 'Pump window: longs favoured if London flushed lower.'],
  ];
  for (const [name, t, tip] of events) {
    const mins = (t - now) / 60000;
    if (mins > HEADSUP_FROM && mins <= HEADSUP) {
      const key = `sess|${ld}|${name}`;
      if (state.sent[key] || await alreadySent(name)) continue;
      let extra = '';
      if (lastM) {
        const i = lastM.n - 1, sc = lastM.score[i];
        extra = `\nLive score ${E.cfg.tf}: ${sc > 0 ? '+' : ''}${Math.round(sc)} · price ${E.fP(lastM.C[i])}\n${lastM.F[i].sess.tag}`;
      }
      await push({ title: mins > 0 ? `${name} in ${Math.ceil(mins)} min` : `${name} started ${Math.max(1, Math.round(-mins))} min ago`, body: tip + extra, tags: ['alarm_clock'], priority: 3 });
      remember(key);
    }
  }
}

// ---------- main ----------
async function main() {
  await loadEngine();
  log(`Engine loaded from ${PAGE}`);
  log(`Watching ${TFS.join(', ')} · threshold ±${THR}${LEAN ? ' · lean alerts on' : ''}${SESSIONS ? ' · session heads-ups on' : ''}`);
  log(DRY ? 'DRY mode: alerts are printed, not sent (set NTFY_TOPIC or TG_TOKEN + TG_CHAT to send).'
          : `Sending to ${[TOPIC && 'ntfy topic ' + TOPIC, TG_CHAT && 'Telegram chat ' + TG_CHAT].filter(Boolean).join(' + ')}`);

  if (ONCE) {
    let lastM = null;
    for (const tf of TFS) {
      const M = lastM = await checkTf(tf);
      const i = M.n - 1, last = M.sigs[M.sigs.length - 1];
      console.log(`\n${tf}: live score ${Math.round(M.score[i])} · price ${E.fP(M.C[i])}\n${reasons(M, i, 5)}`);
      if (last) console.log(`Last signal: ${last.side} at ${E.fP(M.C[last.i])} (${new Date(E.S.bars[last.i].t * 1000).toLocaleString([], { hour12: false })})`);
    }
    await checkSessions(lastM);
    return;
  }

  if (!DRY) await push({ title: 'BTC Signal Desk alerts are on', body: `Watching ${TFS.join(', ')} · threshold ±${THR}. You will get BUY/SELL signals${SESSIONS ? ' and London/NY open heads-ups' : ''} here.`, tags: ['white_check_mark'], priority: 3 });

  const lastBar = {};
  let lastM = null, fails = 0;
  for (;;) {
    try {
      if (Date.now() - engineLoadedAt > 6 * 3600e3) { await loadEngine().catch(e => log('Engine refresh failed:', e.message)); }
      const nowS = Date.now() / 1000;
      for (const tf of TFS) {
        const sec = E.TF[tf].sec, cur = Math.floor(nowS / sec) * sec;
        // evaluate once per new bar, ~8s after it opens (so the previous bar is final)
        if (lastBar[tf] !== cur && nowS - cur >= 8) {
          lastM = await checkTf(tf);
          lastBar[tf] = cur;
        }
      }
      await checkSessions(lastM);
      fails = 0;
    } catch (e) {
      fails++;
      log('Error:', e.message);
      if (fails === 10) await push({ title: 'BTC alerts: data problem', body: `10 failed checks in a row: ${e.message}. Still retrying.`, tags: ['warning'], priority: 3 }).catch(() => {});
    }
    await sleep(15000);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
