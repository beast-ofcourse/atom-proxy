#!/usr/bin/env node
import http from 'node:http';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import readline from 'node:readline';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';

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

// ---------- helpers ----------
function curlFetch(url, headers, timeout) {
  return new Promise((resolve, reject) => {
    const curlArgs = ['-s', '-S', '--max-time', String(timeout), '-w', '\n__STATUS__:%{http_code}'];
    for (const [k, v] of Object.entries(headers)) curlArgs.push('-H', `${k}: ${v}`);
    curlArgs.push(url);
    const child = spawn('curl', curlArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      const marker = '\n__STATUS__:';
      const idx = stdout.lastIndexOf(marker);
      let status = 0;
      let body = stdout;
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

function isDeepModel(model) {
  const m = String(model || '').toLowerCase();
  return m.includes('deep') || m.includes('research');
}

function canonicalModel(model) {
  return isDeepModel(model) ? 'brave/deep-research' : 'brave/leo';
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

function randomId() {
  return 'chatcmpl-' + crypto.randomBytes(12).toString('hex');
}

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

const CREATED = () => Math.floor(Date.now() / 1000);

async function prepareConversation(prompt, isDeep) {
  const timeout = isDeep ? 60000 : 30000;
  // Step 1: nonce + sig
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
  try { tapData = parseTapData(JSON.parse(b1)); } catch (e) { throw new Error('Failed to parse __data.json'); }
  const nonce = tapData.nonce;
  const sig = tapData.sig;
  if (!nonce || !sig) throw new Error('Failed to extract nonce/sig from Brave');

  // Step 2: new conversation
  const symKey = crypto.randomBytes(32).toString('base64url').replace(/=+$/g, '');
  const newParams = new URLSearchParams({
    language: 'en',
    country: 'us',
    ui_lang: 'en-us',
    safesearch: 'moderate',
    force_safesearch: '0',
    units_of_measurement: 'metric',
    use_location: '1',
    geoloc: '50.457x30.532',
    premium_cookie_name: '__Secure-sku#brave-search-premium',
    symmetric_key: symKey,
    source: isDeep ? 'newThread' : 'llmSuggest',
    enable_research: isDeep ? 'true' : 'false',
    q: prompt,
    nonce,
    sig,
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
  try { newJson = JSON.parse(b2); } catch (e) { throw new Error('Failed to parse /new response'); }
  const convId = newJson.id;
  if (!convId) throw new Error('Brave did not return a conversation id');

  const streamParams = new URLSearchParams({
    language: 'en',
    country: 'us',
    ui_lang: 'en-us',
    safesearch: 'moderate',
    force_safesearch: '0',
    units_of_measurement: 'metric',
    use_location: '1',
    geoloc: '50.457x30.532',
    premium_cookie_name: '__Secure-sku#brave-search-premium',
    id: convId,
    query: prompt,
    symmetric_key: symKey,
    enable_inline_entities: 'true',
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

async function handleChat(req, res, body) {
  let parsed;
  try { parsed = JSON.parse(body); } catch (e) { return openAIError(res, 400, 'Invalid JSON body'); }
  const model = parsed.model || 'brave/leo';
  const messages = parsed.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return openAIError(res, 400, 'messages must be a non-empty array');
  }
  const prompt = extractPrompt(messages);
  if (!prompt) return openAIError(res, 400, 'No user message found');
  const stream = !!parsed.stream;
  const isDeep = isDeepModel(model);
  const modelId = canonicalModel(model);

  let prepared;
  try {
    prepared = await prepareConversation(prompt, isDeep);
  } catch (e) {
    console.error('prepare error:', e.message);
    return openAIError(res, 502, e.message, 'upstream_error');
  }

  const { streamUrl, streamHeaders, streamTimeout } = prepared;
  const id = randomId();
  const created = CREATED();

  // spawn curl for stream
  const curlArgs = ['-s', '-N', '--max-time', String(streamTimeout)];
  for (const [k, v] of Object.entries(streamHeaders)) curlArgs.push('-H', `${k}: ${v}`);
  curlArgs.push(streamUrl);

  const child = spawn('curl', curlArgs, { stdio: ['ignore', 'pipe', 'pipe'] });

  const rl = readline.createInterface({ input: child.stdout });
  let stderrBuf = '';
  child.stderr.on('data', (d) => { stderrBuf += d; });

  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    let aborted = false;
    req.on('close', () => { aborted = true; try { child.kill(); } catch {} });

    rl.on('line', (raw) => {
      const line = raw.trim();
      if (!line) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      const t = ev.type;
      if (t === 'text_delta') {
        const delta = ev.delta || '';
        if (delta) {
          const chunk = { id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { content: delta }, finish_reason: null }] };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
      }
    });
    rl.on('close', () => {
      if (aborted) return;
      const finalChunk = { id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
      res.write(`data: ${JSON.stringify(finalChunk)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    child.on('error', (e) => {
      console.error('curl stream error:', e.message);
      if (!res.writableEnded) res.end();
    });
  } else {
    let text = '';
    let usage = null;
    await new Promise((resolve) => {
      rl.on('line', (raw) => {
        const line = raw.trim();
        if (!line) return;
        let ev;
        try { ev = JSON.parse(line); } catch { return; }
        const t = ev.type;
        if (t === 'text_delta') {
          text += ev.delta || '';
        } else if (t === 'usage') {
          usage = ev;
        }
      });
      rl.on('close', resolve);
      child.on('error', resolve);
    });

    const completionTokens = usage ? (usage.completion_tokens || 0) : 0;
    const promptTokens = usage ? (usage.prompt_tokens || 0) : 0;
    const totalTokens = usage ? (usage.total_tokens || (promptTokens + completionTokens)) : (promptTokens + completionTokens);
    const completion = {
      id,
      object: 'chat.completion',
      created,
      model: modelId,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens },
    };
    sendJson(res, 200, completion);
  }
}

// ---------- HTTP server ----------
const server = http.createServer(async (req, res) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  // auth
  if (apiKey) {
    const auth = req.headers['authorization'] || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (token !== apiKey) {
      return openAIError(res, 401, 'Invalid API key', 'authentication_error');
    }
  }

  if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
    return sendJson(res, 200, { status: 'ok' });
  }

  if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
    const now = CREATED();
    return sendJson(res, 200, {
      object: 'list',
      data: [
        { id: 'brave/leo', object: 'model', created: now, owned_by: 'brave' },
        { id: 'brave/deep-research', object: 'model', created: now, owned_by: 'brave' },
      ],
    });
  }

  if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      try {
        await handleChat(req, res, body);
      } catch (e) {
        console.error('handler error:', e);
        if (!res.headersSent) openAIError(res, 500, e.message || 'Internal error');
        else if (!res.writableEnded) res.end();
      }
    });
    return;
  }

  return openAIError(res, 404, `Not found: ${req.method} ${url.pathname}`);
});

server.listen(port, host, () => {
  const banner = [
    '='.repeat(60),
    '  Brave Leo Proxy  v1.0.0  (Node)',
    `  Listening : http://${host}:${port}`,
    `  API base  : http://${host}:${port}/v1`,
    '='.repeat(60),
  ].join('\n');
  console.log(banner);
});

server.on('error', (e) => {
  console.error('Server error:', e.message);
  process.exit(1);
});
