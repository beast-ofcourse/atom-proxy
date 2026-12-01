# Brave Leo Proxy

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![OpenAI Compatible](https://img.shields.io/badge/OpenAI-compatible-412991?logo=openai&logoColor=white)](https://platform.openai.com/docs/api-reference)

An OpenAI-compatible HTTP proxy over **Brave Search's Ask AI** (Brave Leo). Exposes Brave's free AI models as a standard `/v1/chat/completions` endpoint so any OpenAI SDK, tool, or client can use them with zero configuration.

No Brave account, API key, or browser tokens are required — authentication is handled transparently using Brave's own server-signed request tokens.

## Highlights

- **Drop-in OpenAI replacement** — works with the official `openai` SDK, LiteLLM, Cursor, Open WebUI, LangChain, and any tool targeting the OpenAI API
- **Two models** — `brave/leo` (fast, single-pass answer) and `brave/deep-research` (multi-iteration web crawling research report)
- **Streaming & non-streaming** — proper SSE chunks or a single JSON completion
- **Multimodal-ready request parsing** — accepts standard OpenAI content-list format (text extracted)
- **Zero npm dependencies** — pure Node.js 22+ stdlib plus the system `curl` binary
- **Optional API key** — protect the endpoint with `--api-key`
- **Quiet by design** — startup banner to stdout, upstream errors to stderr, nothing else

## Table of contents

- [Quick start](#quick-start)
- [Requirements](#requirements)
- [Command-line options](#command-line-options)
- [API reference](#api-reference)
- [Usage examples](#usage-examples)
- [Models](#models)
- [How it works](#how-it-works)
- [Limitations](#limitations)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## Quick start

```bash
git clone <this-repo>
cd proxy-free-models
node proxy.js
```

The proxy starts on `http://127.0.0.1:9006` and prints a one-time banner:

```
============================================================
  Brave Leo Proxy  v1.0.0  (Node)
  Listening : http://127.0.0.1:9006
  API base  : http://127.0.0.1:9006/v1
============================================================
```

Verify:

```bash
curl http://localhost:9006/health
curl http://localhost:9006/v1/models
```

## Requirements

- **Node.js >= 22** (uses built-in `fetch`-free stdlib and ESM)
- **`curl` on `PATH`** — used for upstream requests to Brave (Brave blocks Node's TLS fingerprint; `curl`'s passes). curl 7.68+ is sufficient.

## Command-line options

| Flag | Default | Description |
| --- | --- | --- |
| `--host` | `127.0.0.1` | Bind address (`0.0.0.0` for LAN/Docker) |
| `--port` | `9006` | TCP port |
| `--api-key KEY` | *(none)* | Require `Authorization: Bearer KEY` on all requests |

```bash
# Expose on all interfaces, protect with a key
node proxy.js --host 0.0.0.0 --port 9006 --api-key mysecret
```

## API reference

### Base URL

```
http://localhost:9006/v1
```

### Endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | Liveness check |
| `GET` | `/v1/models` | List available models |
| `POST` | `/v1/chat/completions` | Create a chat completion |

### `POST /v1/chat/completions`

#### Text completion

```bash
curl http://localhost:9006/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "brave/leo",
    "messages": [{"role": "user", "content": "What is a black hole?"}]
  }'
```

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1749000000,
  "model": "brave/leo",
  "choices": [{
    "index": 0,
    "message": { "role": "assistant", "content": "A black hole is ..." },
    "finish_reason": "stop"
  }],
  "usage": {
    "prompt_tokens": 14521,
    "completion_tokens": 90,
    "total_tokens": 14611
  }
}
```

#### Streaming

```bash
curl http://localhost:9006/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "brave/leo",
    "messages": [{"role": "user", "content": "Explain SSE"}],
    "stream": true
  }'
```

Each chunk:

```
data: {"id":"chatcmpl-...","object":"chat.completion.chunk","created":...,"model":"brave/leo","choices":[{"index":0,"delta":{"content":"Server"},"finish_reason":null}]}

data: [DONE]
```

#### Deep research

```bash
curl http://localhost:9006/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "brave/deep-research",
    "messages": [{"role": "user", "content": "What is quantum entanglement?"}]
  }'
```

Deep research performs multi-iteration web crawling and produces a comprehensive report. Expect 30–120 seconds.

## Usage examples

### Python (official `openai` SDK)

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:9006/v1", api_key="not-used")

# Text — non-streaming
resp = client.chat.completions.create(
    model="brave/leo",
    messages=[{"role": "user", "content": "What is Python?"}],
)
print(resp.choices[0].message.content)

# Text — streaming
stream = client.chat.completions.create(
    model="brave/leo",
    messages=[{"role": "user", "content": "Explain async/await"}],
    stream=True,
)
for chunk in stream:
    print(chunk.choices[0].delta.content or "", end="", flush=True)

# Deep research
resp = client.chat.completions.create(
    model="brave/deep-research",
    messages=[{"role": "user", "content": "Summarize recent advances in fusion energy"}],
)
print(resp.choices[0].message.content)
```

### JavaScript / Node.js

```js
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://localhost:9006/v1",
  apiKey: "not-used",
});

const resp = await client.chat.completions.create({
  model: "brave/leo",
  messages: [{ role: "user", content: "What is JavaScript?" }],
});
console.log(resp.choices[0].message.content);

// Streaming
const stream = await client.chat.completions.create({
  model: "brave/leo",
  messages: [{ role: "user", content: "Explain closures" }],
  stream: true,
});
for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}
```

### LiteLLM

```python
import litellm

litellm.api_base = "http://localhost:9006/v1"

resp = litellm.completion(
    model="openai/brave/leo",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

### Plain `curl`

```bash
curl http://localhost:9006/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"brave/leo","messages":[{"role":"user","content":"Hello!"}]}'
```

## Using with coding agents

This proxy speaks the OpenAI chat-completions protocol, so any agent or tool that accepts a custom OpenAI-compatible base URL can use it. Set the base URL to `http://localhost:9006/v1` and any non-empty string as the API key.

### Environment variables (generic)

Most tools honor these standard variables:

```bash
export OPENAI_BASE_URL="http://localhost:9006/v1"
export OPENAI_API_KEY="not-used"   # any non-empty string
```

### OpenCode

In your OpenCode config (e.g. `~/.config/opencode/opencode.json` or project-level), add a custom provider pointing at the proxy:

```json
{
  "provider": {
    "brave": {
      "npm": "@ai-sdk/openai-compatible",
      "options": {
        "baseURL": "http://localhost:9006/v1",
        "apiKey": "not-used"
      },
      "models": {
        "brave/leo": { "name": "Brave Leo" },
        "brave/deep-research": { "name": "Brave Deep Research" }
      }
    }
  }
}
```

Then select `brave/brave/leo` (or `brave/brave/deep-research`) as your model. Start the proxy before launching OpenCode.

### Codex CLI

Codex reads `OPENAI_BASE_URL` / `OPENAI_API_KEY` from the environment, or `~/.codex/config.toml`:

```toml
[model_providers.brave]
name = "Brave Leo"
base_url = "http://localhost:9006/v1"
env_key = "OPENAI_API_KEY"

[profiles.brave]
model = "brave/leo"
model_provider = "brave"
```

Run with `codex --profile brave`, or set `OPENAI_BASE_URL=http://localhost:9006/v1` and `OPENAI_API_KEY=not-used` and use `--model brave/leo`.

### Aider

```bash
aider --openai-api-base http://localhost:9006/v1 \
      --openai-api-key not-used \
      --model openai/brave/leo
```

Or via env: `OPENAI_API_BASE=http://localhost:9006/v1 aider --model openai/brave/leo`.

### Cursor

Settings → Models → OpenAI API Key: `not-used`, Override OpenAI Base URL: `http://localhost:9006/v1`. Add custom model `brave/leo` / `brave/deep-research`.

### Continue (VS Code / JetBrains)

`~/.continue/config.json`:

```json
{
  "models": [
    {
      "title": "Brave Leo",
      "provider": "openai",
      "model": "brave/leo",
      "apiBase": "http://localhost:9006/v1",
      "apiKey": "not-used"
    },
    {
      "title": "Brave Deep Research",
      "provider": "openai",
      "model": "brave/deep-research",
      "apiBase": "http://localhost:9006/v1",
      "apiKey": "not-used"
    }
  ]
}
```

### Cline / Roo Code

Settings → API Provider: OpenAI Compatible → Base URL `http://localhost:9006/v1`, API Key `not-used`, Model ID `brave/leo` (or `brave/deep-research`).

### Open WebUI / LibreChat / Lobe Chat

Add an OpenAI-compatible connection with base URL `http://localhost:9006/v1` and key `not-used`; models auto-discover via `/v1/models`.

### LangChain (Python)

```python
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    model="brave/leo",
    base_url="http://localhost:9006/v1",
    api_key="not-used",
)
print(llm.invoke("Hello!").content)
```

### Notes for agents

- **Deep research is slow** (30–120s). Raise your client's request timeout accordingly; some agents default to 30–60s and will abort.
- **No tool/function calling** — Brave Ask returns plain text answers; do not enable tool use.
- **No vision** — images are not forwarded; text only.
- **No conversation history** — each call is independent; agents that rely on multi-turn server-side state won't work, but agents that send full history in `messages` work fine (only the last user message is used as the query).
- Start the proxy before the agent and keep it running.

## Models

| Model ID | Description |
| --- | --- |
| `brave/leo` | Standard Ask Brave — fast, single-pass answer grounded in web search |
| `brave/deep-research` | Deep Research — multi-iteration web crawling, comprehensive report (30–120s) |

Aliases `brave`, `brave-deep-research`, and `brave/deep-research` are also accepted.

## How it works

Brave Search exposes an Ask AI feature at `search.brave.com/ask` that returns answers grounded in live web search. This proxy bridges that feature to the OpenAI API:

1. **Nonce/sig** — fetches a server-signed token from `search.brave.com/ask/__data.json`
2. **Conversation** — creates a new conversation via `/api/tap/v1/new`
3. **Stream** — opens `/api/tap/v1/stream` and converts newline-delimited JSON events (`text_delta`, `usage`, …) into OpenAI `chat.completion` / `chat.completion.chunk` objects

Each request is independent — no conversation history is carried over.

## Limitations

- **Single-turn** — no conversation history; each request starts a fresh conversation
- **Rate limits** — Brave may throttle heavy usage; the proxy returns `429`-style errors as `502` with the upstream message
- **Text-focused** — images in multimodal content arrays are not forwarded to Brave (text parts are extracted)
- **Brave Search ToS** — usage is subject to Brave's terms of service
- **Requires `curl`** — Node's TLS fingerprint is blocked by Brave's edge; the proxy shells out to `curl`

## Troubleshooting

- **`curl: command not found`** / requests fail immediately → install `curl` (`apt install curl`, `dnf install curl`, `brew install curl`)
- **`502 Failed to extract nonce/sig`** → Brave changed its page format or is blocking your IP; retry later or check connectivity with `curl https://search.brave.com/ask`
- **Deep research times out** → increase patience; research can take up to 5 minutes for complex queries
- **Port in use** → change with `--port`

## Running as a daemon

### systemd (Linux)

```ini
# /etc/systemd/system/brave-leo-proxy.service
[Unit]
Description=Brave Leo Proxy
After=network-online.target

[Service]
ExecStart=/usr/bin/node /opt/brave-leo-proxy/proxy.js --host 127.0.0.1 --port 9006
Restart=on-failure
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now brave-leo-proxy
```

## License

MIT. See [LICENSE](LICENSE).