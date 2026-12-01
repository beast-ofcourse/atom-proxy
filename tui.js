#!/usr/bin/env node
import http from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const execFileP = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROXY_PATH = path.join(__dirname, 'proxy.js');
const GW_PORT = process.env.PORT || 9006;
const GW_HOST = process.env.HOST || '127.0.0.1';
const BASE = `http://${GW_HOST}:${GW_PORT}`;

// ---------- state ----------
const state = {
  screen: 'dashboard',
  menuIndex: 0,
  gwProcess: null,
  gwRunning: false,
  logs: [],
  maxLogs: 200,
  health: null,
  models: [],
  vpn: null,
  selectedModel: '',
  prompt: '',
  lastResponse: '',
  busy: false,
  message: '',
  messageTs: 0,
};

const MENU = [
  { key: '1', label: 'Dashboard', screen: 'dashboard' },
  { key: '2', label: 'Backends', screen: 'backends' },
  { key: '3', label: 'Models', screen: 'models' },
  { key: '4', label: 'Test model', screen: 'test' },
  { key: '5', label: 'VPN / IP', screen: 'vpn' },
  { key: '6', label: 'Logs', screen: 'logs' },
  { key: '7', label: 'Settings', screen: 'settings' },
  { key: '8', label: 'Help', screen: 'help' },
  { key: 'q', label: 'Quit', screen: 'quit' },
];

// ---------- colors ----------
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  bgBlue: '\x1b[44m',
};

function color(s, c) { return `${c}${s}${C.reset}`; }
function bold(s) { return `${C.bold}${s}${C.reset}`; }

// ---------- rendering ----------
function clear() { process.stdout.write('\x1b[2J\x1b[H'); }
function hideCursor() { process.stdout.write('\x1b[?25l'); }
function showCursor() { process.stdout.write('\x1b[?25h'); }

function box(title, lines, width = 78) {
  const top = '┌' + '─'.repeat(width - 2) + '┐';
  const bot = '└' + '─'.repeat(width - 2) + '┘';
  const out = [color(top, C.cyan)];
  if (title) {
    const t = ` ${title} `;
    const pad = width - 2 - t.length;
    out.push(color('│', C.cyan) + bold(t) + ' '.repeat(Math.max(0, pad)) + color('│', C.cyan));
    out.push(color('├' + '─'.repeat(width - 2) + '┤', C.cyan));
  }
  for (const l of lines) {
    const stripped = l.replace(/\x1b\[[0-9;]*m/g, '');
    const pad = width - 2 - stripped.length;
    out.push(color('│', C.cyan) + l + ' '.repeat(Math.max(0, pad)) + color('│', C.cyan));
  }
  out.push(color(bot, C.cyan));
  return out;
}

function render() {
  clear();
  const w = 80;
  const lines = [];
  // Header
  lines.push(color('╔' + '═'.repeat(w - 2) + '╗', C.magenta));
  lines.push(color('║', C.magenta) + bold('  FREE AI GATEWAY — CONTROL PANEL  ') + ' '.repeat(w - 36) + color('║', C.magenta));
  lines.push(color('╚' + '═'.repeat(w - 2) + '╝', C.magenta));
  lines.push('');

  // Menu bar
  const menuLine = MENU.map((m, i) => {
    const lbl = `${m.key})${m.label}`;
    return i === state.menuIndex ? color(`[${lbl}]`, C.bgBlue + C.white + C.bold) : color(lbl, C.gray);
  }).join('  ');
  lines.push(menuLine);
  lines.push(color('─'.repeat(w), C.gray));
  lines.push('');

  // Screen content
  switch (state.screen) {
    case 'dashboard': renderDashboard(lines, w); break;
    case 'backends': renderBackends(lines, w); break;
    case 'models': renderModels(lines, w); break;
    case 'test': renderTest(lines, w); break;
    case 'vpn': renderVpn(lines, w); break;
    case 'logs': renderLogs(lines, w); break;
    case 'settings': renderSettings(lines, w); break;
    case 'help': renderHelp(lines, w); break;
  }

  // Message toast
  if (state.message && Date.now() - state.messageTs < 4000) {
    lines.push('');
    lines.push(color('  ▶ ' + state.message, C.yellow));
  }

  // Footer
  lines.push('');
  lines.push(color('─'.repeat(w), C.gray));
  lines.push(color('  ↑/↓ navigate  Enter select  1-8 screens  r refresh  q quit  Esc back', C.dim));

  process.stdout.write(lines.join('\n') + '\n');
}

function renderDashboard(lines, w) {
  const h = state.health;
  const statusColor = h ? C.green : C.red;
  const statusText = h ? 'RUNNING' : 'STOPPED';
  lines.push(...box('STATUS', [
    `Gateway: ${color(statusText, statusColor + C.bold)}   URL: ${BASE}`,
    `Backends: ${h ? h.backends.join(', ') : '—'}`,
    `VPN: ${h ? (h.vpn.available ? color('available', C.green) : color('not installed', C.gray)) : '—'}   IP-switch: ${h ? (h.vpn.enabled ? 'on' : 'off') : '—'}`,
    `Rate-limited: ${h && h.rate_limited.length ? color(h.rate_limited.join(', '), C.red) : color('none', C.green)}`,
    `Models: ${state.models.length}`,
  ], w));
  lines.push('');
  lines.push(...box('QUICK ACTIONS', [
    '  s  Start gateway     x  Stop gateway     R  Restart',
    '  v  Refresh status     m  Switch to models view',
  ], w));
}

function renderBackends(lines, w) {
  lines.push(...box('BACKENDS', [
    '  Name            Enabled   Status',
    ... (state.health ? state.health.backends.map((b) => {
      const rl = state.health.rate_limited.includes(b);
      return `  ${b.padEnd(16)} yes       ${rl ? color('RATE-LIMITED', C.red) : color('ok', C.green)}`;
    }) : ['  (gateway not running)']),
  ], w));
  lines.push('');
  lines.push(color('  Backends are toggled via env vars (BRAVE_ENABLED, KILO_ENABLED, ...). Restart gateway after changes.', C.dim));
}

function renderModels(lines, w) {
  const list = state.models.slice(0, 30);
  lines.push(...box('MODELS (first 30)', [
    ...(list.length ? list.map((m) => `  ${m.id}`) : ['  (none / gateway not running)']),
    ...(state.models.length > 30 ? [`  ... and ${state.models.length - 30} more`] : []),
  ], w));
}

function renderTest(lines, w) {
  lines.push(...box('TEST MODEL', [
    `Model: ${state.selectedModel || '(none selected — go to Models and pick one)'}`,
    `Prompt: ${state.prompt || '(empty)'}`,
    '',
    '  Enter model id + prompt, then press T to run.',
    '  (Use "pick" to choose from list)',
  ], w));
  if (state.lastResponse) {
    lines.push('');
    lines.push(...box('RESPONSE', state.lastResponse.split('\n').slice(0, 20), w));
  }
}

function renderVpn(lines, w) {
  const v = state.vpn;
  lines.push(...box('VPN / IP SWITCHING', [
    `freevpn installed: ${v ? color('yes', C.green) : color('checking...', C.gray)}`,
    `Status: ${v && v.connected ? color('CONNECTED', C.green) : color('disconnected', C.gray)}`,
    `Public IP: ${v ? (v.public_ip || '—') : '—'}`,
    `Location: ${v ? (v.location || '—') : '—'}`,
    `Tier: ${v ? (v.license && v.license.tier || '—') : '—'}`,
    v && v.free_tier ? `Free tier: ${v.free_tier.state} (remaining ${v.free_tier.session_remaining_seconds || 0}s)` : '',
  ], w));
  lines.push('');
  lines.push(...box('ACTIONS', [
    '  u  Connect (up)      d  Disconnect (down)',
    '  a  Alternate IP      r  Refresh status',
    '  s  Switch region     (type region slug)',
  ], w));
}

function renderLogs(lines, w) {
  const tail = state.logs.slice(-25);
  lines.push(...box('GATEWAY LOGS (last 25)', [
    ...(tail.length ? tail : ['  (no logs)']),
  ], w));
}

function renderSettings(lines, w) {
  lines.push(...box('SETTINGS', [
    `HOST=${GW_HOST}  PORT=${GW_PORT}`,
    '',
    '  Backends toggled via env vars before starting gateway:',
    '  BRAVE_ENABLED, KILO_ENABLED, GREXLABS_ENABLED, OVH_ENABLED,',
    '  POLLINATIONS_ENABLED, GEMINI_API_KEY, GROQ_API_KEY, ...',
    '  VPN_IP_SWITCH_ENABLED=1',
    '',
    '  Edit .env or pass env vars when starting.',
  ], w));
}

function renderHelp(lines, w) {
  lines.push(...box('HELP', [
    '  Free AI Gateway TUI — keyboard shortcuts:',
    '',
    '  1-8     Jump to screen',
    '  ↑/↓     Navigate menu',
    '  Enter   Select menu item',
    '  r       Refresh current view',
    '  s/x/R   Start/Stop/Restart gateway (dashboard)',
    '  u/d/a   VPN up/down/alternate-ip (vpn screen)',
    '  t       Run test (test screen, after entering model+prompt)',
    '  Esc     Back to dashboard',
    '  q/Ctrl+C  Quit',
    '',
    '  Gateway must be running for API calls. Start with "s".',
  ], w));
}

// ---------- gateway process management ----------
function startGateway() {
  if (state.gwRunning) { msg('Gateway already running'); return; }
  state.gwProcess = spawn('node', [PROXY_PATH], {
    cwd: process.cwd(),
    env: { ...process.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  state.gwRunning = true;
  state.gwProcess.stdout.on('data', (d) => {
    for (const l of d.toString().split('\n')) if (l.trim()) pushLog(color(l, C.gray));
  });
  state.gwProcess.stderr.on('data', (d) => {
    for (const l of d.toString().split('\n')) if (l.trim()) pushLog(color(l, C.red));
  });
  state.gwProcess.on('exit', (code) => {
    state.gwRunning = false;
    state.gwProcess = null;
    pushLog(color(`Gateway exited (code ${code})`, C.yellow));
    msg('Gateway stopped');
    render();
  });
  msg('Gateway started');
}

function stopGateway() {
  if (!state.gwRunning || !state.gwProcess) { msg('Gateway not running'); return; }
  try { state.gwProcess.kill('SIGTERM'); } catch {}
  msg('Stopping gateway...');
}

function restartGateway() { stopGateway(); setTimeout(startGateway, 1500); }

function pushLog(line) {
  state.logs.push(line);
  if (state.logs.length > state.maxLogs) state.logs.shift();
}

// ---------- data fetching ----------
async function fetchJson(path, timeout = 5000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(`${BASE}${path}`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    clearTimeout(t);
    return null;
  }
}

async function refreshStatus() {
  state.health = await fetchJson('/health');
  if (state.health) {
    const m = await fetchJson('/v1/models');
    if (m && m.data) state.models = m.data;
    state.gwRunning = true;
  } else {
    state.models = [];
    state.gwRunning = false;
  }
  await refreshVpn();
}

async function refreshVpn() {
  try {
    const r = await execFileP('freevpn', ['status', '--json'], { timeout: 10000 });
    state.vpn = JSON.parse(r.stdout);
  } catch {
    state.vpn = null;
  }
}

async function vpnCmd(args) {
  try {
    const r = await execFileP('freevpn', args, { timeout: 60000 });
    let j = null;
    try { j = JSON.parse(r.stdout); } catch {}
    msg(j && j.ok === false ? (j.error && j.error.message) || 'done' : 'done');
    await refreshVpn();
  } catch (e) {
    msg('vpn error: ' + (e.message || e));
  }
  render();
}

// ---------- input handling for test screen ----------
async function promptInput(label, current) {
  showCursor();
  process.stdin.setRawMode(false);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => {
    rl.question(color(`  ${label}: `, C.cyan) + (current ? color(`[${current}] `, C.gray) : ''), (a) => resolve(a.trim() || current));
  });
  rl.close();
  process.stdin.setRawMode(true);
  process.stdin.resume();
  hideCursor();
  return answer;
}

async function runTest() {
  if (!state.selectedModel) {
    state.selectedModel = await promptInput('Model id', state.models.length ? state.models[0].id : '');
  }
  if (!state.prompt) {
    state.prompt = await promptInput('Prompt', 'Say hi in 5 words');
  }
  state.lastResponse = 'Running...';
  render();
  state.busy = true;
  try {
    const r = await fetch(`${BASE}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: state.selectedModel, messages: [{ role: 'user', content: state.prompt }], stream: false }),
    });
    const d = await r.json();
    if (d.error) state.lastResponse = 'ERROR: ' + (d.error.message || JSON.stringify(d.error));
    else state.lastResponse = (d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '(empty)';
  } catch (e) {
    state.lastResponse = 'ERROR: ' + e.message;
  }
  state.busy = false;
  render();
}

// ---------- key handling ----------
function msg(m) { state.message = m; state.messageTs = Date.now(); }

function handleKey(key) {
  if (key === '\u0003') { cleanup(); process.exit(0); }
  if (key === '\x1b') {
    if (state.screen !== 'dashboard') { state.screen = 'dashboard'; render(); }
    else { cleanup(); process.exit(0); }
    return;
  }
  // arrows
  if (key === '\x1b[A') { state.menuIndex = (state.menuIndex - 1 + MENU.length) % MENU.length; render(); return; }
  if (key === '\x1b[B') { state.menuIndex = (state.menuIndex + 1) % MENU.length; render(); return; }
  if (key === '\r') {
    const m = MENU[state.menuIndex];
    if (m.screen === 'quit') { cleanup(); process.exit(0); }
    state.screen = m.screen;
    render();
    return;
  }
  // number keys
  const num = parseInt(key, 10);
  if (num >= 1 && num <= 8) {
    const m = MENU[num - 1];
    state.menuIndex = num - 1;
    state.screen = m.screen;
    render();
    return;
  }
  if (key === 'q') { cleanup(); process.exit(0); }
  if (key === 'r') { refreshStatus().then(render); msg('Refreshed'); render(); return; }

  // screen-specific
  if (state.screen === 'dashboard') {
    if (key === 's') { startGateway(); render(); }
    else if (key === 'x') { stopGateway(); render(); }
    else if (key === 'R') { restartGateway(); render(); }
    else if (key === 'v') { refreshStatus().then(() => { msg('Refreshed'); render(); }); }
    else if (key === 'm') { state.screen = 'models'; render(); }
  } else if (state.screen === 'vpn') {
    if (key === 'u') { vpnCmd(['up']); }
    else if (key === 'd') { vpnCmd(['down']); }
    else if (key === 'a') { vpnCmd(['alternate-ip']); }
    else if (key === 's') {
      promptInput('Region slug', '').then((r) => { if (r) vpnCmd(['set-region', r]); });
    }
  } else if (state.screen === 'test') {
    if (key === 't') { runTest(); }
    else if (key === 'p') { promptInput('Model id', state.selectedModel).then((r) => { state.selectedModel = r; render(); }); }
    else if (key === 'e') { promptInput('Prompt', state.prompt).then((r) => { state.prompt = r; render(); }); }
  }
}

function cleanup() {
  showCursor();
  if (state.gwProcess) try { state.gwProcess.kill('SIGTERM'); } catch {}
}

// ---------- main ----------
async function main() {
  if (!process.stdin.isTTY) {
    console.error('This TUI requires an interactive terminal (TTY). Run: node tui.js');
    process.exit(1);
  }
  hideCursor();
  await refreshStatus();
  render();
  // auto-refresh
  setInterval(() => {
    if (state.screen === 'dashboard' || state.screen === 'vpn') {
      refreshStatus().then(render).catch(() => {});
    }
  }, 5000);

  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', handleKey);
}

main().catch((e) => { showCursor(); console.error(e); process.exit(1); });
process.on('exit', showCursor);
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });