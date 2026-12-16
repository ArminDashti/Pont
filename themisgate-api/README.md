# ThemisGate API

NestJS gateway. Clients call one base path and the model id picks the provider: OpenRouter (`openrouter-…` or a native `author/slug` id) or OpenCode Go (`opencode-…` or a native slug).

## Routes

Both `/api/v1/...` and `/v1/...` are served by the API itself.

| Method | Path |
| --- | --- |
| GET | `/health` |
| GET | `/api/v1/models`, `/models/user`, `/models/count` |
| GET | `/api/v1/models/{author}/{slug}/endpoints`, `/providers`, `/endpoints/zdr`, `/generation?id=` |
| POST | `/api/v1/chat/completions` |
| POST | `/api/v1/responses` |
| POST | `/api/v1/messages`, `/api/v1/messages/count_tokens` |
| POST | `/api/v1/embeddings` |

```text
http://localhost:9880/api/v1
```

Send `Authorization: Bearer themisgate_sk_…` (or `x-api-key` for Anthropic clients). Upstream keys stay on the server (`OPENROUTER_API_KEY`, `OPENCODE_GO_API_KEY`).

## Standards behaviour

- **OpenRouter** is used natively on every skin (`/chat/completions`, `/responses`, `/messages`, `/embeddings`): requests and responses pass through unchanged apart from the model id.
- **OpenCode Go** routes each model to the API declared by its live catalog entry (`api` / `recommended_api`). When the client speaks a different protocol, Chat ↔ Messages ↔ Responses are translated in both directions (streaming included).
- **Model catalogs** are cached per provider (see `THEMISGATE_MODEL_CATALOG_TTL_MS`) and back `/models`, exact id resolution, and Go capability-aware request cleaning. OpenCode Go and OpenRouter catalogs are read anonymously (they reject invalid credentials) and authenticate only if the endpoint requires it.
- **Errors** use the client's skin: OpenRouter `{error:{code,message,metadata}}`, Responses error codes, or the Anthropic `{type:"error",error}` envelope.
- **Sessions**: `x-opencode-session` and Go's native session headers are preserved; body `session_id`/`prompt_cache_key` is honoured; otherwise a stable id is derived from the conversation's first user message. OpenRouter bodies get a `session_id` when the client omits it.
- **Account administration** endpoints (`/credits`, `/key`, `/keys`, guardrails, BYOK, workspaces, …) are deliberately not exposed: the gateway holds the admin's upstream credentials.

## Environment

| Variable | Description |
| --- | --- |
| `THEMISGATE_PORT` | Listen port (default `9880`) |
| `OPENCODE_GO_BASE_URL` | Upstream inference root |
| `OPENCODE_GO_API_KEY` | OpenCode Go platform key |
| `OPENROUTER_API_KEY` | OpenRouter key |
| `THEMISGATE_USER_AGENT` | Fallback upstream User-Agent when the client sends none (default `themisgate/0.1.0`) |
| `THEMISGATE_MODEL_CATALOG_TTL_MS` | Catalog freshness window (default `300000`) |
| `THEMISGATE_MODEL_CATALOG_TIMEOUT_MS` | Catalog request timeout (default `20000`) |

## Scripts

```bash
pnpm --filter @themisgate/api dev
pnpm --filter @themisgate/api test
pnpm --filter @themisgate/api build
```
