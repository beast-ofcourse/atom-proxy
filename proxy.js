#!/usr/bin/env node
import http from 'node:http';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';

// ---------- Load .env (cwd, then home) ----------
function loadEnvFile(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const line of content.split('\\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {}
}
loadEnvFile(path.join(process.cwd(), '.env'));
loadEnvFile(path.join(process.env.HOME || '', '.config', 'free-ai-gateway', '.env'));

// ---------- CLI ----------
const args = process.argv.slice(2);
let host = '127.0.0.1';
let port = 9006;
let apiKey = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--host') host = args[++i];
  else if (a === '--port') port = parseInt(args[++i], 10);
  else if (a === '--api-key') apiKey = args[++i];
}

const ENV = (k, d = '') => (process.env[k] ?? d).trim();

// ---------- shared helpers ----------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function openAIError(res, status, message, type = 'invalid_request_error') {
  sendJson(res, status, { error: { message, type, param: null, code: null } });
}

function randomId() { return 'chatcmpl-' + crypto.randomBytes(12).toString('hex'); }
const NOW = () => Math.floor(Date.now() / 1000);

function curlFetch(url, headers, timeout) {
  return new Promise((resolve, reject) => {
    const curlArgs = ['-s', '-S', '--max-time', String(timeout), '-w', '\n__STATUS__:%{http_code}'];
    for (const [k, v] of Object.entries(headers)) curlArgs.push('-H', `${k}: ${v}`);
    curlArgs.push(url);
    const child = spawn('curl', curlArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      const marker = '\n__STATUS__:';
      const idx = stdout.lastIndexOf(marker);
      let status = 0, body = stdout;
      if (idx !== -1) {
        status = parseInt(stdout.slice(idx + marker.length).trim(), 10) || 0;
        body = stdout.slice(0, idx);
      }
      if (code !== 0) return reject(new Error(`curl exit ${code}: ${stderr || body}`));
      resolve({ status, body, stderr });
    });
  });
}

function parseTapData(raw) {
  const result = {};
  if (!raw || raw.type !== 'data' || !Array.isArray(raw.nodes)) return result;
  for (const node of raw.nodes) {
    if (!node || node.type !== 'data' || !Array.isArray(node.data) || node.data.length < 2) continue;
    const nd = node.data;
    const schema = nd[0];
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) continue;
    const pageIdx = schema.page;
    if (!(typeof pageIdx === 'number' && pageIdx > 0 && pageIdx < nd.length)) continue;
    if (nd[pageIdx] !== 'tap') continue;
    const tokenIdx = schema.token;
    if (typeof tokenIdx === 'number' && tokenIdx > 0 && tokenIdx < nd.length) {
      const token = nd[tokenIdx];
      if (token && typeof token === 'object' && !Array.isArray(token)) {
        for (const [k, vi] of Object.entries(token)) {
          if (typeof vi === 'number' && vi > 0 && vi < nd.length) result[k] = nd[vi];
        }
      }
    }
    break;
  }
  return result;
}

function extractPrompt(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    const c = m.content;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      return c.filter((p) => p && p.type === 'text').map((p) => p.text || '').join('\n');
    }
  }
  return '';
}

// ---------- Brave adapter (curl-based) ----------
async function bravePrepare(prompt, isDeep) {
  const timeout = isDeep ? 60000 : 30000;
  const dataParams = new URLSearchParams({ q: prompt, 'x-sveltekit-invalidated': '11' });
  if (isDeep) dataParams.set('enable_research', 'true');
  const dataUrl = `https://search.brave.com/ask/__data.json?${dataParams}`;
  const dataHeaders = {
    'accept': 'application/json',
    'accept-language': 'en-US,en;q=0.9',
    'cache-control': 'no-cache',
    'pragma': 'no-cache',
    'user-agent': UA,
    'referer': 'https://search.brave.com/ask?q=&source=llmSuggest',
  };
  const { status: s1, body: b1 } = await curlFetch(dataUrl, dataHeaders, timeout);
  if (s1 && s1 >= 400) throw new Error(`Brave __data.json HTTP ${s1}`);
  let tapData;
  try { tapData = parseTapData(JSON.parse(b1)); } catch { throw new Error('Failed to parse __data.json'); }
  const nonce = tapData.nonce, sig = tapData.sig;
  if (!nonce || !sig) throw new Error('Failed to extract nonce/sig from Brave');

  const symKey = crypto.randomBytes(32).toString('base64url').replace(/=+$/g, '');
  const newParams = new URLSearchParams({
    language: 'en', country: 'us', ui_lang: 'en-us', safesearch: 'moderate',
    force_safesearch: '0', units_of_measurement: 'metric', use_location: '1',
    geoloc: '50.457x30.532',
    premium_cookie_name: '__Secure-sku#brave-search-premium',
    symmetric_key: symKey,
    source: isDeep ? 'newThread' : 'llmSuggest',
    enable_research: isDeep ? 'true' : 'false',
    q: prompt, nonce, sig,
  });
  const newUrl = `https://search.brave.com/api/tap/v1/new?${newParams}`;
  const newHeaders = {
    'accept': 'application/json',
    'user-agent': UA,
    'referer': `https://search.brave.com/ask?q=${encodeURIComponent(prompt)}&source=newThread`,
  };
  const { status: s2, body: b2 } = await curlFetch(newUrl, newHeaders, timeout);
  if (s2 && s2 >= 400) throw new Error(`Brave /new HTTP ${s2}`);
  let newJson;
  try { newJson = JSON.parse(b2); } catch { throw new Error('Failed to parse /new response'); }
  const convId = newJson.id;
  if (!convId) throw new Error('Brave did not return a conversation id');

  const streamParams = new URLSearchParams({
    language: 'en', country: 'us', ui_lang: 'en-us', safesearch: 'moderate',
    force_safesearch: '0', units_of_measurement: 'metric', use_location: '1',
    geoloc: '50.457x30.532',
    premium_cookie_name: '__Secure-sku#brave-search-premium',
    id: convId, query: prompt, symmetric_key: symKey, enable_inline_entities: 'true',
  });
  const streamUrl = `https://search.brave.com/api/tap/v1/stream?${streamParams}`;
  const streamHeaders = {
    'accept': 'text/event-stream',
    'user-agent': UA,
    'origin': 'https://search.brave.com',
    'referer': `https://search.brave.com/ask?q=${encodeURIComponent(prompt)}&source=newThread&conversation=${convId}`,
  };
  const streamTimeout = isDeep ? 600 : 120;
  return { streamUrl, streamHeaders, streamTimeout };
}

const braveAdapter = {
  name: 'brave',
  async listModels() { return ['brave/leo', 'brave/deep-research']; },
  isDeep(model) { return /deep|research/i.test(model); },
  async chatNonStream({ model }) {
    // model already validated; prompt passed separately via closure? We'll handle in dispatch
    throw new Error('brave chatNonStream requires prompt context');
  },
};

// Brave handled specially in dispatch (needs prompt). We'll inline.

// ---------- Compat adapter factory (OpenAI-compatible upstreams) ----------
function makeCompatAdapter({ name, baseUrl, apiKey = '', freeFilter = null }) {
  const headers = () => {
    const h = { 'Content-Type': 'application/json', 'User-Agent': UA };
    if (apiKey) h['Authorization'] = `Bearer ${apiKey}`;
    return h;
  };
  return {
    name,
    baseUrl,
    apiKey,
    async listModels() {
      try {
        const r = await fetch(`${baseUrl}/models`, { headers: headers(), signal: AbortSignal.timeout(15000) });
        if (!r.ok) return [];
        const d = await r.json();
        const raw = (d.data || d.models || []).filter(Boolean);
        const filtered = freeFilter ? raw.filter((m) => freeFilter(m.id || m.name, m)) : raw;
        const ids = filtered.map((m) => m.id || m.name).filter(Boolean);
        return ids.map((id) => `${name}/${id}`);
      } catch {
        return [];
      }
    },
    async chatNonStream({ model, messages, timeout }) {
      const upstreamModel = model.slice(name.length + 1);
      const r = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ model: upstreamModel, messages, stream: false }),
        signal: AbortSignal.timeout(timeout * 1000),
      });
      if (!r.ok) {
        const txt = await r.text();
        throw new Error(`${name} HTTP ${r.status}: ${txt.slice(0, 300)}`);
      }
      const json = await r.json();
      json.model = model;
      return json;
    },
    async chatStream({ model, messages, res, timeout }) {
      const upstreamModel = model.slice(name.length + 1);
      const r = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ model: upstreamModel, messages, stream: true }),
        signal: AbortSignal.timeout(timeout * 1000),
      });
      if (!r.ok) {
        const txt = await r.text();
        throw new Error(`${name} HTTP ${r.status}: ${txt.slice(0, 300)}`);
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      const nodeStream = Readable.fromWeb(r.body);
      nodeStream.pipe(res);
      await new Promise((resolve) => {
        nodeStream.on('end', resolve);
        nodeStream.on('error', (e) => { console.error(`${name} stream err:`, e.message); resolve(); });
        res.on('close', () => { try { nodeStream.destroy(); } catch {} resolve(); });
      });
    },
  };
}

// ---------- VPN / IP switching (freevpn CLI) ----------
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileP = promisify(execFile);

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

let vpnAvailable = false;
let vpnEnabled = ENV('VPN_IP_SWITCH_ENABLED', '1') === '1';

async function execFreevpn(args, timeout = 30000) {
  const { stdout, stderr } = await execFileP('freevpn', args, { timeout, encoding: 'utf8' });
  let parsed = null;
  try { parsed = JSON.parse(stdout); } catch {}
  return { ok: true, stdout, stderr, json: parsed };
}

async function detectVpn() {
  if (!vpnEnabled) { vpnAvailable = false; return; }
  try {
    await execFreevpn(['version', '--json'], 10000);
    vpnAvailable = true;
  } catch {
    vpnAvailable = false;
  }
}

const rateLimitedUntil = new Map();
const RATE_LIMIT_COOLDOWN = {
  brave: 120000, kilo: 60000, grexlabs: 60000, ovh: 60000,
  pollinations: 60000, llm7: 3600000, aihorde: 60000,
  gemini: 60000, groq: 60000, mistral: 60000,
  cerebras: 60000, ollama: 30000,
};

function isRateLimited(name) { return (rateLimitedUntil.get(name) || 0) > Date.now(); }
function markRateLimited(name) {
  rateLimitedUntil.set(name, Date.now() + (RATE_LIMIT_COOLDOWN[name] || 60000));
}
function allRateLimited() {
  const bs = enabledBackends();
  return bs.length > 0 && bs.every((b) => isRateLimited(b.name));
}
function isRateLimitError(e) {
  const m = String(e && e.message || '').toLowerCase();
  return m.includes('429') || m.includes('rate limit') || m.includes('rate_limit') || m.includes('too many requests');
}

let lastIpSwitch = 0;
let ipSwitchLock = Promise.resolve();
async function switchIp() {
  if (!vpnAvailable || !vpnEnabled) return false;
  const prev = ipSwitchLock;
  let resolveLock;
  ipSwitchLock = new Promise((r) => { resolveLock = r; });
  await prev;
  try {
    if (Date.now() - lastIpSwitch < 30000) return false;
    lastIpSwitch = Date.now();
    // Try in-region IP rotation first (cheapest).
    try {
      const r = await execFreevpn(['alternate-ip', '--json'], 30000);
      const j = r.json;
      if (!j || j.ok !== false) {
        rateLimitedUntil.clear();
        console.error('VPN: rotated IP via alternate-ip');
        return true;
      }
    } catch (e) {
      console.error('VPN alternate-ip failed:', e.message);
    }
    // Fallback: disconnect + reconnect.
    try { await execFreevpn(['down'], 30000); } catch {}
    await sleep(1500);
    let up;
    try { up = await execFreevpn(['up', '--json'], 60000); }
    catch (e) { console.error('VPN up failed:', e.message); return false; }
    const j = up.json;
    if (j && j.error && j.error.code === 'free_break') {
      const wait = (j.data && j.data.break_remaining_seconds) || 120;
      console.error(`VPN: free break, waiting ${wait}s`);
      await sleep((wait + 3) * 1000);
      try { up = await execFreevpn(['up', '--json'], 60000); } catch (e) { console.error('VPN up retry failed:', e.message); return false; }
    }
    if (up.json && up.json.ok) {
      rateLimitedUntil.clear();
      console.error('VPN: reconnected, IP switched');
      return true;
    }
    // up may have succeeded with exit 0 but no json ok field
    if (up.ok) {
      rateLimitedUntil.clear();
      console.error('VPN: reconnected');
      return true;
    }
    return false;
  } finally {
    resolveLock();
  }
}

// ---------- Backend registry ----------
const backends = [];

// Brave (keyless, curl-based)
backends.push({ name: 'brave', adapter: null, enabled: ENV('BRAVE_ENABLED', '1') === '1' });

// Kilo (keyless)
backends.push({
  name: 'kilo',
  adapter: makeCompatAdapter({
    name: 'kilo',
    baseUrl: 'https://api.kilo.ai/api/gateway/v1',
    freeFilter: (id) => /free/i.test(id),
  }),
  enabled: ENV('KILO_ENABLED', '1') === '1',
});

// Grexlabs (keyless, :free models)
backends.push({
  name: 'grexlabs',
  adapter: makeCompatAdapter({
    name: 'grexlabs',
    baseUrl: 'https://www.grexlabs.in/api/v1',
    freeFilter: (id) => /:free$/i.test(id) || id === 'auto',
  }),
  enabled: ENV('GREXLABS_ENABLED', '1') === '1',
});

// OVHcloud (keyless)
backends.push({
  name: 'ovh',
  adapter: makeCompatAdapter({
    name: 'ovh',
    baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
  }),
  enabled: ENV('OVH_ENABLED', '1') === '1',
});

// Pollinations (keyless)
backends.push({
  name: 'pollinations',
  adapter: makeCompatAdapter({
    name: 'pollinations',
    baseUrl: 'https://text.pollinations.ai/openai',
  }),
  enabled: ENV('POLLINATIONS_ENABLED', '1') === '1',
});

// LLM7 (keyless anonymous tier = 'turbo' models)
backends.push({
  name: 'llm7',
  adapter: makeCompatAdapter({
    name: 'llm7',
    baseUrl: 'https://api.llm7.io/v1',
    freeFilter: (id, m) => (m && m.tier === 'turbo') || /turbo/i.test(m && m.tier || ''),
  }),
  enabled: ENV('LLM7_ENABLED', '1') === '1',
});

// AI Horde (keyless, anonymous key '0000000000')
backends.push({
  name: 'aihorde',
  adapter: makeCompatAdapter({
    name: 'aihorde',
    baseUrl: 'https://oai.aihorde.net/v1',
    apiKey: '0000000000',
  }),
  enabled: ENV('AIHORDE_ENABLED', '1') === '1',
});

// Keyed providers (optional)
if (ENV('GEMINI_API_KEY')) {
  backends.push({
    name: 'gemini',
    adapter: makeCompatAdapter({
      name: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: ENV('GEMINI_API_KEY'),
    }),
    enabled: true,
  });
}
if (ENV('GROQ_API_KEY')) {
  backends.push({
    name: 'groq',
    adapter: makeCompatAdapter({
      name: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: ENV('GROQ_API_KEY'),
    }),
    enabled: true,
  });
}
if (ENV('MISTRAL_API_KEY')) {
  backends.push({
    name: 'mistral',
    adapter: makeCompatAdapter({
      name: 'mistral',
      baseUrl: 'https://api.mistral.ai/v1',
      apiKey: ENV('MISTRAL_API_KEY'),
    }),
    enabled: true,
  });
}
if (ENV('CEREBRAS_API_KEY')) {
  backends.push({
    name: 'cerebras',
    adapter: makeCompatAdapter({
      name: 'cerebras',
      baseUrl: 'https://api.cerebras.ai/v1',
      apiKey: ENV('CEREBRAS_API_KEY'),
    }),
    enabled: true,
  });
}
const ollamaBase = ENV('OLLAMA_BASE_URL');
if (ollamaBase) {
  backends.push({
    name: 'ollama',
    adapter: makeCompatAdapter({
      name: 'ollama',
      baseUrl: ollamaBase.replace(/\/$/, ''),
    }),
    enabled: true,
  });
}

const enabledBackends = () => backends.filter((b) => b.enabled);

function findBackend(model) {
  const bs = enabledBackends().sort((a, b) => b.name.length - a.name.length);
  for (const b of bs) {
    if (model === b.name || model.startsWith(b.name + '/')) return b;
  }
  return null;
}

// ---------- Model cache ----------
let modelCache = { ts: 0, data: null };
async function getAllModels() {
  const now = Date.now();
  if (modelCache.data && now - modelCache.ts < 5 * 60 * 1000) return modelCache.data;
  const results = await Promise.all(
    enabledBackends().map(async (b) => {
      if (b.name === 'brave') return ['brave/leo', 'brave/deep-research'];
      try {
        const ids = await b.adapter.listModels();
        return ids;
      } catch {
        return [];
      }
    })
  );
  const flat = results.flat();
  const data = flat.map((id) => ({ id, object: 'model', created: NOW(), owned_by: id.split('/')[0] }));
  modelCache = { ts: now, data };
  return data;
}

// ---------- Brave non-stream helper ----------
async function braveNonStream({ model, prompt, res }) {
  const isDeep = /deep|research/i.test(model);
  const prepared = await bravePrepare(prompt, isDeep);
  const { streamUrl, streamHeaders, streamTimeout } = prepared;
  const curlArgs = ['-s', '-N', '--max-time', String(streamTimeout)];
  for (const [k, v] of Object.entries(streamHeaders)) curlArgs.push('-H', `${k}: ${v}`);
  curlArgs.push(streamUrl);
  const child = spawn('curl', curlArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });
  let text = '', usage = null;
  await new Promise((resolve) => {
    rl.on('line', (raw) => {
      const line = raw.trim();
      if (!line) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.type === 'text_delta') text += ev.delta || '';
      else if (ev.type === 'usage') usage = ev;
    });
    rl.on('close', resolve);
    child.on('error', resolve);
  });
  const completionTokens = usage ? (usage.completion_tokens || 0) : 0;
  const promptTokens = usage ? (usage.prompt_tokens || 0) : 0;
  const totalTokens = usage ? (usage.total_tokens || (promptTokens + completionTokens)) : (promptTokens + completionTokens);
  return {
    id: randomId(),
    object: 'chat.completion',
    created: NOW(),
    model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens },
  };
}

// ---------- HTTP server ----------
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (apiKey) {
    const auth = req.headers['authorization'] || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (token !== apiKey) return openAIError(res, 401, 'Invalid API key', 'authentication_error');
  }

  if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
    return sendJson(res, 200, {
      status: 'ok',
      backends: enabledBackends().map((b) => b.name),
      vpn: { available: vpnAvailable, enabled: vpnEnabled },
      rate_limited: enabledBackends().filter((b) => isRateLimited(b.name)).map((b) => b.name),
    });
  }

  if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
    const data = await getAllModels();
    return sendJson(res, 200, { object: 'list', data });
  }

  if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return openAIError(res, 400, 'Invalid JSON body'); }

      const model = parsed.model;
      if (!model) return openAIError(res, 400, 'model is required');
      const messages = parsed.messages;
      if (!Array.isArray(messages) || messages.length === 0) return openAIError(res, 400, 'messages must be a non-empty array');
      const prompt = extractPrompt(messages);
      if (!prompt) return openAIError(res, 400, 'No user message found');
      const stream = !!parsed.stream;

      const backend = findBackend(model);
      if (!backend) return openAIError(res, 400, `Unknown model: ${model}. See /v1/models.`);

      const timeout = stream ? 300 : 120;

      let attempt = 0;
      while (true) {
        if (isRateLimited(backend.name)) {
          if (allRateLimited() && vpnAvailable && attempt < 1) {
            const switched = await switchIp();
            if (switched) { attempt++; continue; }
          }
          return openAIError(res, 429, `${backend.name} is rate-limited. Try another model or wait.`);
        }
        try {
          if (backend.name === 'brave') {
            const isDeep = /deep|research/i.test(model);
            const canonical = isDeep ? 'brave/deep-research' : 'brave/leo';
            if (stream) {
              const prepared = await bravePrepare(prompt, isDeep);
              const { streamUrl, streamHeaders, streamTimeout } = prepared;
              const curlArgs = ['-s', '-N', '--max-time', String(streamTimeout)];
              for (const [k, v] of Object.entries(streamHeaders)) curlArgs.push('-H', `${k}: ${v}`);
              curlArgs.push(streamUrl);
              const child = spawn('curl', curlArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
              const rl = readline.createInterface({ input: child.stdout });
              res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
              });
              const id = randomId();
              const created = NOW();
              let aborted = false;
              req.on('close', () => { aborted = true; try { child.kill(); } catch {} });
              rl.on('line', (raw) => {
                const line = raw.trim();
                if (!line) return;
                let ev;
                try { ev = JSON.parse(line); } catch { return; }
                if (ev.type === 'text_delta') {
                  const delta = ev.delta || '';
                  if (delta) {
                    const chunk = { id, object: 'chat.completion.chunk', created, model: canonical, choices: [{ index: 0, delta: { content: delta }, finish_reason: null }] };
                    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
                  }
                }
              });
              rl.on('close', () => {
                if (aborted) return;
                const finalChunk = { id, object: 'chat.completion.chunk', created, model: canonical, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
                res.write(`data: ${JSON.stringify(finalChunk)}\n\n`);
                res.write('data: [DONE]\n\n');
                res.end();
              });
              child.on('error', (e) => { console.error('brave stream err:', e.message); if (!res.writableEnded) res.end(); });
            } else {
              const completion = await braveNonStream({ model: canonical, prompt });
              sendJson(res, 200, completion);
            }
          } else {
            const adapter = backend.adapter;
            if (stream) {
              await adapter.chatStream({ model, messages, res, timeout });
            } else {
              const json = await adapter.chatNonStream({ model, messages, timeout });
              sendJson(res, 200, json);
            }
          }
          break;
        } catch (e) {
          console.error(`${backend.name} error:`, e.message);
          if (isRateLimitError(e)) {
            markRateLimited(backend.name);
            if (allRateLimited() && vpnAvailable && attempt < 1 && !res.headersSent) {
              const switched = await switchIp();
              if (switched) { attempt++; continue; }
            }
          }
          if (!res.headersSent) openAIError(res, isRateLimitError(e) ? 429 : 502, e.message, 'upstream_error');
          else if (!res.writableEnded) res.end();
          break;
        }
      }
    });
    return;
  }

  return openAIError(res, 404, `Not found: ${req.method} ${url.pathname}`);
});

detectVpn().then(() => {
  server.listen(port, host, () => {
    const banner = [
      '='.repeat(60),
      '  Free AI Gateway  v2.0.0  (Node)',
      `  Listening : http://${host}:${port}`,
      `  API base  : http://${host}:${port}/v1`,
      `  Backends  : ${enabledBackends().map((b) => b.name).join(', ')}`,
      `  VPN       : ${vpnAvailable ? 'available (auto IP-switch on)' : 'not available'}`,
      '='.repeat(60),
    ].join('\n');
    console.log(banner);
  });
});

server.on('error', (e) => {
  console.error('Server error:', e.message);
  process.exit(1);
});
