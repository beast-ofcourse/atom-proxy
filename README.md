# Free AI Gateway

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![OpenAI Compatible](https://img.shields.io/badge/OpenAI-compatible-412991?logo=openai&logoColor=white)](https://platform.openai.com/docs/api-reference)

An OpenAI-compatible HTTP gateway that aggregates **multiple keyless/anonymous AI providers** behind a single `/v1/chat/completions` endpoint. Point OpenCode, Codex, Cursor, Aider, or any OpenAI SDK at one base URL and get ~80 free models — no accounts, no API keys required for the default backends.

Default (keyless) backends: **Brave Leo**, **Kilo Gateway**, **Grexlabs**, **OVHcloud AI Endpoints**, **Pollinations**. Optional keyed backends (Gemini, Groq, Mistral, Cerebras, Ollama) can be enabled via environment variables.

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

## Installing, updating & uninstalling

### Prerequisites

- Node.js >= 22 (`node --version`)
- `curl` on `PATH` (used for the Brave backend)
- Optional: [Free VPN CLI](https://freevpnapp.org/cli) for automatic IP switching

### Install from source

```bash
git clone <this-repo>
cd proxy-free-models
chmod +x proxy.js tui.js
npm link
```

This registers two global commands:

```bash
free-ai-gateway            # start the gateway (foreground, port 9006)
free-ai-gateway-tui       # open the interactive control panel
```

Both work from any directory. The gateway loads `.env` from the current working directory if present, then `~/.config/free-ai-gateway/.env`.

### Verify installation

```bash
which free-ai-gateway free-ai-gateway-tui
free-ai-gateway &          # start in background
sleep 4
curl http://127.0.0.1:9006/health
```

### Update

Pull the latest code and re-link:

```bash
cd proxy-free-models
git pull
npm link
```

`npm link` re-links the (possibly changed) files in place, so the global commands immediately use the new version. Restart any running gateway afterward:

```bash
# if running in foreground: Ctrl+C then
free-ai-gateway

# if running as a service:
sudo systemctl restart free-ai-gateway
```

Check the version banner on startup (`Free AI Gateway v2.0.0`) to confirm.

### Uninstall

```bash
npm unlink -g free-ai-gateway
```

This removes the global `free-ai-gateway` and `free-ai-gateway-tui` commands. The source tree and any `.env` files are left untouched. To fully remove:

```bash
rm -rf proxy-free-models
rm -f ~/.config/free-ai-gateway/.env
```

If you installed the systemd service:

```bash
sudo systemctl disable --now free-ai-gateway
sudo rm /etc/systemd/system/free-ai-gateway.service
sudo systemctl daemon-reload
```

### Run as a background service (optional)

```bash
sudo tee /etc/systemd/system/free-ai-gateway.service >/dev/null <<'EOF'
[Unit]
Description=Free AI Gateway
After=network-online.target

[Service]
ExecStart=/usr/bin/env free-ai-gateway
Restart=on-failure
Environment=KILO_ENABLED=1
Environment=VPN_IP_SWITCH_ENABLED=1

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl enable --now free-ai-gateway
```

### Run as a background service (optional)

```bash
# systemd example
sudo tee /etc/systemd/system/free-ai-gateway.service >/dev/null <<'EOF'
[Unit]
Description=Free AI Gateway
After=network-online.target

[Service]
ExecStart=/usr/bin/env free-ai-gateway
Restart=on-failure
Environment=KILO_ENABLED=1
Environment=VPN_IP_SWITCH_ENABLED=1

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl enable --now free-ai-gateway

## Interactive TUI

A terminal control panel for managing the gateway, backends, VPN, and testing models:

```bash
npm run tui
# or
node tui.js
```

Features:
- Live dashboard (gateway status, backends, VPN, rate-limited, model count)
- Start / stop / restart gateway
- Browse models
- Test a model interactively (enter model + prompt, see response)
- VPN control (connect, disconnect, alternate IP, switch region)
- Live log tail
- Settings view

Keyboard: `1-8` jump to screen, `↑/↓` + `Enter` navigate menu, `r` refresh, `s/x/R` start/stop/restart, `q` quit.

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

- **Node.js >= 22**
- **`curl` on `PATH`** — used for Brave upstream (Brave blocks Node's TLS fingerprint; `curl`'s passes). Other backends use Node's `fetch` directly.

## Configuration (environment variables)

| Variable | Default | Description |
| --- | --- | --- |
| `BRAVE_ENABLED` | `1` | Enable Brave Leo backend |
| `KILO_ENABLED` | `1` | Enable Kilo Gateway backend |
| `GREXLABS_ENABLED` | `1` | Enable Grexlabs backend |
| `OVH_ENABLED` | `1` | Enable OVHcloud backend |
| `POLLINATIONS_ENABLED` | `1` | Enable Pollinations backend |
| `LLM7_ENABLED` | `1` | Enable LLM7 backend |
| `AIHORDE_ENABLED` | `1` | Enable AI Horde backend |
| `GEMINI_API_KEY` | — | Enable Gemini backend |
| `GROQ_API_KEY` | — | Enable Groq backend |
| `MISTRAL_API_KEY` | — | Enable Mistral backend |
| `CEREBRAS_API_KEY` | — | Enable Cerebras backend |
| `OLLAMA_BASE_URL` | — | Enable Ollama (e.g. `http://localhost:11434/v1`) |
| `VPN_IP_SWITCH_ENABLED` | `1` | Enable auto IP switching via freevpn CLI |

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

## Backends & models

Model IDs are namespaced as `<backend>/<upstream-model>`. `GET /v1/models` returns the live list (refreshed every 5 minutes).

### Keyless (enabled by default)

| Backend | Env toggle | Upstream | Example model ID | Notes |
| --- | --- | --- | --- | --- |
| `brave` | `BRAVE_ENABLED` | Brave Search Ask AI | `brave/leo`, `brave/deep-research` | curl-based; deep research takes 30–120s |
| `kilo` | `KILO_ENABLED` | `api.kilo.ai` | `kilo/kilo-auto/free`, `kilo/openrouter/free` | 11 free models; 200 req/hr/IP |
| `grexlabs` | `GREXLABS_ENABLED` | `grexlabs.in` | `grexlabs/auto:free`, `grexlabs/deepseek/deepseek-v4:free` | 30 free models |
| `ovh` | `OVH_ENABLED` | OVHcloud AI Endpoints | `ovh/Meta-Llama-3_3-70B-Instruct` | 8 models; 2 req/min/IP/model |
| `pollinations` | `POLLINATIONS_ENABLED` | Pollinations | `pollinations/openai-fast` | anonymous tier; tools support |
| `llm7` | `LLM7_ENABLED` | LLM7.io | `llm7/gpt-oss:20b`, `llm7/codestral-latest` | anonymous turbo tier (IP quota ~1h) |
| `aihorde` | `AIHORDE_ENABLED` | AI Horde | `aihorde/koboldcpp/Apertus-v1.5-8B` | volunteer-run; anonymous key `0000000000` |

## Automatic IP switching on rate limits (optional)

When **all** backends are rate-limited, the gateway can automatically rotate your public IP using the [Free VPN CLI](https://freevpnapp.org/cli) (`freevpn`), resetting per-IP rate limits. This is opt-in via availability: if `freevpn` is installed, it's enabled by default.

Install Free VPN CLI (one-time, needs sudo):

```bash
curl -fsSL https://freevpnapp.org/install.sh | sh
sudo freevpn install
```

Behavior:
- Per-backend rate-limit tracking: on a `429`, the backend is marked limited for a cooldown (60–120s).
- If the requested backend is limited but others aren't, the gateway returns `429` (try another model).
- If **all** backends are limited, the gateway runs `freevpn alternate-ip` (in-region rotation), falling back to `freevpn down && freevpn up`, handling free-tier "free break" waits automatically. Then retries the request once.
- A 30s cooldown prevents thrashing.
- Disable with `VPN_IP_SWITCH_ENABLED=0`.

Free tier caveat: Free VPN gives 30-min sessions + 3-min breaks, so heavy usage may hit breaks. Paid removes limits.

### Keyed (enable by setting the env var)

| Backend | Env var | Upstream | Example model ID |
| --- | --- | --- | --- |
| `gemini` | `GEMINI_API_KEY` | Google AI Studio | `gemini/gemini-2.0-flash` |
| `groq` | `GROQ_API_KEY` | Groq | `groq/llama-3.3-70b-versatile` |
| `mistral` | `MISTRAL_API_KEY` | Mistral la Plateforme | `mistral/mistral-small-latest` |
| `cerebras` | `CEREBRAS_API_KEY` | Cerebras | `cerebras/llama3.1-8b` |
| `ollama` | `OLLAMA_BASE_URL` | local Ollama | `ollama/llama3.2` |

Disable any backend with `BRAVE_ENABLED=0`, `KILO_ENABLED=0`, etc.

### Streaming

All backends support streaming (`"stream": true`) and non-streaming. The gateway normalizes each upstream's SSE format into OpenAI `chat.completion.chunk` events.

### Deep research (Brave)

`brave/deep-research` performs multi-iteration web crawling and produces a comprehensive report. Expect 30–120 seconds — raise your client's request timeout accordingly.

## How it works

The gateway exposes one OpenAI-compatible surface and dispatches each request to the backend selected by the model's prefix:

- **Brave** — reverse-engineered SvelteKit tap protocol (nonce/sig → conversation → stream), curl-based.
- **Kilo / Grexlabs / OVH / Pollinations / Gemini / Groq / Mistral / Cerebras / Ollama** — thin adapters over their native OpenAI-compatible endpoints, using Node's `fetch`.

`GET /v1/models` aggregates model lists from all enabled backends (cached 5 minutes). `POST /v1/chat/completions` looks up the model prefix, calls the matching adapter, and normalizes the response (streaming or not) into OpenAI format.

Each request is independent — no conversation history is carried over.

## Limitations

- **Single-turn** — no conversation history; each request starts a fresh conversation (only the last user message is used as the query for Brave)
- **Rate limits** — each backend enforces its own limits (Kilo 200 req/hr/IP, OVH 2 req/min/IP/model, etc.); the gateway returns upstream errors as `502`
- **Text-focused** — images in multimodal content arrays are not forwarded (text parts are extracted)
- **No tool/function calling** — backends return plain text; do not enable tool use
- **Requires `curl`** — only for the Brave backend; other backends use Node `fetch`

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