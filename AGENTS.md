# AGENTS.md

## Git workflow (required)

After any change, always:
1. Test it locally to make sure everything is OK (build, type-check, tests, and the affected runtime behaviour).
2. Commit the change on a new branch and push it to GitHub (`origin`).
3. Create a pull request for it.
4. Merge the pull request into the `main` branch.
5. Make sure everything is committed and pushed to GitHub, and that local `main` is pulled and in sync with `origin/main`.

## Endpoints documentation (required)

- Keep `ENDPOINTS.md` **always up to date**: every added, changed, or removed route in `pont-api`
  must be reflected there in the same change.

## Gateway standards (required)

Pont is a bridge to **OpenCode Go** and **OpenRouter**. Every gateway change must keep the
client-facing API conformant with their published standards:

- **OpenCode Go** — https://opencode.ai/docs/go
  - `GET https://opencode.ai/inference/go/v1/models` is the routing source of truth: each model
    declares its `api` map (`base_url`, capabilities, `compatibility`) and `recommended_api`.
    Keep the static fallback table in `packages/opencode-go` in sync with it.
  - Chat/responses/messages require a stable `x-opencode-session` per conversation. Preserve the
    native session headers Go recognises (`x-claude-code-session-id`, `session_id`/`session-id`,
    `x-session-id`, `x-session-affinity`, `x-conversation-id`) instead of shadowing them.
  - Forward the client's own `User-Agent`; `PONT_USER_AGENT` is only the fallback.
- **OpenRouter** — https://openrouter.ai/docs/api_reference/overview
  - The three skins (`/chat/completions`, `/responses`, `/messages`) plus `/embeddings` and the
    models catalog. Pass requests/responses through untouched unless routing requires a change.
  - Errors: `{"error":{"code","message","metadata":{"error_type"}}}` on OpenRouter-shaped routes;
    Anthropic envelopes on `/messages`. Preserve `X-Generation-Id`, `Retry-After`, and other
    upstream response headers, plus SSE keep-alive comments.
  - Forward `HTTP-Referer`, `X-OpenRouter-Title` (`X-Title`), `X-OpenRouter-Categories`, and the
    `session_id`/`prompt_cache_key` request fields.
- **Bridge only across protocols.** Translate Chat ↔ Messages ↔ Responses only when the upstream
  model does not serve the client's protocol; keep tools, images, reasoning, stop reasons, and
  usage/cache counters intact in both directions, including streaming and mid-stream errors.
- **Never expose upstream account administration** (`/credits`, `/key`, `/keys`, guardrails,
  BYOK, workspaces, SCIM, batches, files): the gateway holds the admin's upstream credentials.
- Every behaviour change needs tests under `pont-api/src` (`pnpm --filter @pont/api test`) and a
  clean `pnpm --filter @pont/api run type-check`.
