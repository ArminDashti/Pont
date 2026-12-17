# Pont Endpoints

Complete list of HTTP endpoints exposed by `@pont/api`. **Keep this file up to date with every
controller change** (see `AGENTS.md`). Source of truth:
`pont-api/src/gateway/unified-gateway.controller.ts`,
`pont-api/src/admin/admin.controller.ts`,
`pont-api/src/health/health.controller.ts`,
`pont-api/src/webui/webui.controller.ts`.

## Gateway (client-facing)

Served on **both** `/api/v1/...` and `/v1/...`.

- Auth: `Authorization: Bearer pont_sk_…` (Anthropic clients may use `x-api-key`).
- Session header: `x-opencode-session` (or native headers such as `x-claude-code-session-id`,
  `session_id`, `x-session-id`, `x-session-affinity`, `x-conversation-id`).
- OpenRouter attribution headers forwarded: `HTTP-Referer`, `X-OpenRouter-Title` (`X-Title`),
  `X-OpenRouter-Categories`.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/v1/models` | Unified models catalog (OpenRouter filters: `q`, `output_modalities`, `supported_parameters`, `context`, `min_price`, `max_price`, `sort`, `limit`, `offset`, …). |
| GET | `/api/v1/models/user` | Models available to the authenticated user. |
| GET | `/api/v1/models/count` | Model count. |
| GET | `/api/v1/models/:author/:slug/endpoints` | OpenRouter model endpoints for `author/slug`. |
| GET | `/api/v1/providers` | OpenRouter providers catalog. |
| GET | `/api/v1/endpoints/zdr` | OpenRouter zero-data-retention endpoints. |
| GET | `/api/v1/generation` | OpenRouter generation stats (`?id=`). |
| POST | `/api/v1/chat/completions` | Chat Completions (OpenAI/OpenRouter skin). |
| POST | `/api/v1/responses` | Responses API (OpenAI skin). |
| POST | `/api/v1/messages` | Anthropic Messages API. |
| POST | `/api/v1/messages/count_tokens` | Anthropic token counting. |
| POST | `/api/v1/embeddings` | Embeddings (OpenRouter skin). |

## Admin (`/api/admin`)

Admin auth via session cookie `pont_admin` or `Authorization: Bearer <admin session token>`
(returned by `POST /api/admin/login`). Body limit is 1 MB.

### Auth & overview

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/admin/login` | Body `{ username, password }`; sets cookie and returns `{ username, email, fullName, token }`. |
| GET | `/api/admin/session` | Current admin session. |
| POST | `/api/admin/logout` | Destroys current session and clears cookie. |
| GET | `/api/admin/overview` | Counts: users, requests, providers with keys. |

### Provider keys & models

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/admin/provider-keys` | List providers and key status/masked key. |
| PUT | `/api/admin/provider-keys/:id` | Body `{ apiKey }`; set provider API key. |
| GET | `/api/admin/models` | Upstream models with pricing and free flag per provider. |

### Logs

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/admin/logs` | Request log; query `username?`, `limit?` (default 100, max 500), `offset?`. |

### Users

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/admin/users` | List users with stats, groups, limits, usage. |
| POST | `/api/admin/users` | Create user; returns user and generated `gatewayApiKey`. |
| PATCH | `/api/admin/users/:username` | Update profile (`username`, `fullName`, `email`) or `{ enabled }`. |
| DELETE | `/api/admin/users/:username` | Delete user (cannot delete signed-in admin). |
| DELETE | `/api/admin/users/:username/stats` | Reset a user's logs/stats. |
| POST | `/api/admin/users/:username/password` | Body `{ password }`; reset password. |
| GET | `/api/admin/users/:username/api-key` | Reveal user's gateway API key. |
| POST | `/api/admin/users/:username/api-key` | Rotate user's gateway API key. |
| GET | `/api/admin/users/:username/models` | User model assignment (`modelIds`, `customized`, `groupModelIds`). |
| PUT | `/api/admin/users/:username/models` | Body `{ modelIds: string[] }`; set user models. |
| GET | `/api/admin/users/:username/limits` | User limits and usage. |
| PUT | `/api/admin/users/:username/limits` | Set user limits; returns limits and usage. |

### Groups

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/admin/groups` | List groups with limits and usage. |
| POST | `/api/admin/groups` | Create group. |
| GET | `/api/admin/groups/:id` | Get group detail. |
| PATCH | `/api/admin/groups/:id` | Update group. |
| DELETE | `/api/admin/groups/:id` | Delete group. |
| PUT | `/api/admin/groups/:id/members` | Set group members. |
| PUT | `/api/admin/groups/:id/models` | Set group models. |
| GET | `/api/admin/groups/:id/limits` | Group limits and usage. |
| PUT | `/api/admin/groups/:id/limits` | Set group limits; returns limits and usage. |

## Service

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Liveness check (`{ ok: true, service: '@pont/api' }`). |
| GET | `/*` | WebUI static SPA fallback (`index.html`); 404 when `PONT_WEBUI_DIST` is unset. |

## Intentionally not exposed

Upstream account administration (`/credits`, `/key`, `/keys`, guardrails, BYOK, workspaces, SCIM,
batches, files) and image/video/audio generation endpoints are not proxied.
