# VersoGate

Unified LLM gateway and WebUI. VersoGate is a **bridge** to **[OpenCode Go](https://opencode.ai/docs/go)** and **[OpenRouter](https://openrouter.ai/docs/api_reference/overview)**: it exposes their API standards on one base URL, keeps the upstream keys server-side, and issues per-user gateway keys (`versogate_sk_…`).

## What “follows the standards” means here

| Upstream | Client-facing surface |
| --- | --- |
| OpenRouter | `POST /chat/completions`, `/responses`, `/messages`, `/embeddings`; `GET /models` (OpenRouter query language), `/models/user`, `/models/count`, `/models/{author}/{slug}/endpoints`, `/providers`, `/endpoints/zdr`, `/generation`. OpenRouter request/response fields, error envelope, attribution headers, and SSE conventions are preserved. |
| OpenCode Go | `POST /chat/completions`, `/responses`, `/messages` (+ `/messages/count_tokens`), `/embeddings`; `GET /models`. Each model is routed to the API it declares in the live catalog (`api` / `recommended_api`), with `x-opencode-session`, the client's `User-Agent`, and the native session headers preserved. |

- **Pass-through first.** Same-protocol calls are forwarded byte-for-byte (only `model` is rewritten) and upstream status, headers (`x-opencode-log-id`, `X-Generation-Id`, `Retry-After`, …), bodies, and SSE keep-alive comments reach the client unchanged.
- **Bridge only when needed.** OpenRouter natively serves all three text protocols, so it is never translated. An OpenCode Go model serves exactly one API; when a client speaks a different protocol, VersoGate translates Chat ↔ Messages ↔ Responses in both directions, including streaming, tools, images, reasoning, stop reasons, and usage/cache counters.
- **Two model-id styles.** VersoGate ids (`or-anthropic-claude-sonnet-4.5`, `ocg-kimi-k3`) and the upstreams' native ids (`anthropic/claude-sonnet-4.5`, `kimi-k3`, or `author/slug:variant`). Native ids are matched against the cached catalogs, so ids returned by `/models` always map back exactly.
- **Errors match the skin.** `/chat/completions`, `/embeddings`, and catalog routes use OpenRouter's `{"error":{"code","message","metadata":{"error_type"}}}`; `/responses` uses the Responses error shape; `/messages` uses Anthropic's `{"type":"error","error":{…},"request_id"}` envelope.
- **Not bridged on purpose:** upstream account administration (`/credits`, `/key`, `/keys`, guardrails, BYOK, workspaces, SCIM, batches, files) is never exposed, because the gateway holds the admin's upstream credentials. Image/video/audio generation endpoints are not covered yet.

## Local development

```powershell
cd C:\Users\armin\GitHub\VersoGate
$env:VERSOGATE_OPENVPN_SKIP = "1"
pnpm install
pnpm --filter @versogate/opencode-go run build
pnpm --filter @versogate/api run dev
# separate terminal
pnpm --filter @versogate/webui run dev
```

- API: http://127.0.0.1:9880 (`/api/v1/...` and, like OpenCode Go, `/v1/...`)
- WebUI: http://127.0.0.1:9881
- Default admin (empty DB): `admin@versogate.local` / `admin@versogate.local` — sign in with this email at http://127.0.0.1:9881. The per-user gateway key is printed once in API logs on first boot; issue or rotate keys from **Users → Manage**.

## Environment

| Variable | Description |
|----------|-------------|
| `VERSOGATE_PORT` | API port (default `9880`) |
| `VERSOGATE_DB_PATH` | SQLite path (default `data/versogate.db`) |
| `VERSOGATE_USER_AGENT` | Fallback upstream User-Agent when the client sends none (default `versogate/0.1.0`); the client's own UA is forwarded |
| `VERSOGATE_WEBUI_ORIGIN` | CORS origin for admin/WebUI routes (default `http://127.0.0.1:9881`). Gateway routes are open to any origin, like OpenRouter |
| `VERSOGATE_MODEL_CATALOG_TTL_MS` | How long a provider `/models` catalog stays fresh (default `300000`) |
| `VERSOGATE_MODEL_CATALOG_TIMEOUT_MS` | Timeout for a provider `/models` request (default `20000`) |
| `OPENROUTER_API_KEY` | Fallback OpenRouter key |
| `OPENCODE_GO_API_KEY` | Fallback OpenCode Go key |
| `OPENCODE_GO_BASE_URL` | OpenCode Go upstream root |
| `VERSOGATE_OPENVPN_SKIP` | `1` to skip VPN (dev) |
| `VERSOGATE_OPENVPN_CONFIG` | Filename under `openvpn/` (default `client.ovpn`) |

## Client usage

Send the per-user gateway key as `Authorization: Bearer versogate_sk_…` (Anthropic SDKs may use `x-api-key`). Session login tokens are not accepted.

```http
Authorization: Bearer <your versogate gateway key>
x-opencode-session: <optional-session-id>   # or a native header: x-claude-code-session-id, session_id, x-session-id, …
```

Endpoints (both prefixes work; nginx serves `/v1/...` in production):

| Method | Path |
| --- | --- |
| GET | `/api/v1/models` (OpenRouter filters: `q`, `output_modalities`, `supported_parameters`, `context`, `min_price`, `max_price`, `sort`, `limit`, `offset`, …) |
| GET | `/api/v1/models/user`, `/api/v1/models/count` |
| GET | `/api/v1/models/{author}/{slug}/endpoints`, `/api/v1/providers`, `/api/v1/endpoints/zdr`, `/api/v1/generation?id=` |
| POST | `/api/v1/chat/completions`, `/api/v1/responses`, `/api/v1/messages`, `/api/v1/messages/count_tokens`, `/api/v1/embeddings` |

### Sessions

OpenCode Go requires a session id for routing and prompt caching. VersoGate forwards `x-opencode-session` when the client sends it, preserves Go's native session headers (`x-claude-code-session-id`, `session_id`/`session-id`, `x-session-id`, `x-session-affinity`, `x-conversation-id`) without shadowing them, uses body `session_id` / `prompt_cache_key` when present, and otherwise derives a stable UUID from the conversation's first user message. OpenRouter requests get the same id in the body `session_id` field (unless the client set one), enabling sticky routing and prompt-cache hits.

### Claude Code (Anthropic Messages API)

```bash
export ANTHROPIC_BASE_URL=https://versogate.example.com   # nginx maps /v1/... ; use http://127.0.0.1:9880/v1 for a local API
export ANTHROPIC_API_KEY=<your versogate gateway key>
```

Use a Messages-native model (e.g. `claude-haiku-5-5`) or a VersoGate id (e.g. `ocg-claude-haiku-5-5`). Other models are translated to their declared upstream API automatically.

### OpenCode (native OpenCode Go provider)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "opencode-go": {
      "npm": "@ai-sdk/openai-compatible",
      "options": { "baseURL": "https://versogate.example.com/v1", "apiKey": "{env:VERSOGATE_API_KEY}" }
    }
  },
  "model": "opencode-go/kimi-k3"
}
```

Native ids (`kimi-k3`, `grok-4.7`, …) and VersoGate ids (`ocg-kimi-k3`) both work.

### Codex / Responses API

```toml
# ~/.codex/config.toml
model = "grok-4.7"
model_provider = "versogate"

[model_providers.versogate]
name = "VersoGate"
base_url = "https://versogate.example.com/v1"
env_key = "VERSOGATE_API_KEY"
wire_api = "responses"
```

### OpenAI / OpenRouter SDKs

```ts
const client = new OpenAI({ baseURL: 'https://versogate.example.com/v1', apiKey: process.env.VERSOGATE_API_KEY });
await client.chat.completions.create({ model: 'anthropic/claude-sonnet-4.5', messages: [{ role: 'user', content: 'Hi' }] });
```

OpenRouter-compatible attribution headers are forwarded: `HTTP-Referer`, `X-OpenRouter-Title` (`X-Title`), `X-OpenRouter-Categories`.

- `GET /health` — liveness.

## Docker (local)

```powershell
docker compose up -d --build
```

- API: http://127.0.0.1:9880 (image `versogate-api:local`, SQLite in volume `versogate_versogate-data`)
- WebUI: http://127.0.0.1:9881 (image `versogate-webui:local`, static nginx build; `/api` and `/v1` are proxied to `api`)

Pass provider keys through the environment (`OPENROUTER_API_KEY`, `OPENCODE_GO_API_KEY`). `docker compose down` keeps the volume; never use `-v`.

VPN configs: see [openvpn/README.md](openvpn/README.md).
