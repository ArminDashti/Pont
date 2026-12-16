import { createHash, randomUUID } from 'node:crypto';

import { extractTitle } from '../logging/request-meta.js';

export const SESSION_HEADER = 'x-opencode-session';

/**
 * Headers OpenCode Go recognises in place of `x-opencode-session` (verified against the live
 * service). A bridge must preserve them instead of masking them with a generated id.
 * - `x-claude-code-session-id` — Claude Code
 * - `session_id` / `session-id` — Codex and other CLI agents
 * - `x-session-id`, `x-session-affinity`, `x-conversation-id` — other agent harnesses
 */
const NATIVE_SESSION_HEADERS = [
  'x-claude-code-session-id',
  'session_id',
  'session-id',
  'x-session-id',
  'x-session-affinity',
  'x-conversation-id',
] as const;

export type SessionSource = 'client' | 'native' | 'body' | 'derived' | 'generated';

export interface SessionResolution {
  sessionId: string;
  source: SessionSource;
  /** Header that carried the client's session id, when there was one. */
  sourceHeader?: string;
  /**
   * True when OpenCode Go should receive `x-opencode-session`. False when the client already
   * sent one of Go's native session headers, which must be preserved rather than shadowed.
   */
  sendOpencodeHeader: boolean;
  /** True when the gateway invented the id; clients get it echoed back on the response. */
  generated: boolean;
}

export interface SessionInput {
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  username?: string;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Session id carried in the request body. Covers OpenRouter's `session_id` (all inference
 * endpoints), OpenAI's `prompt_cache_key`, and Claude Code's JSON `metadata.user_id`.
 */
export function sessionIdFromBody(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  const direct = stringField(record, 'session_id') ?? stringField(record, 'prompt_cache_key');
  if (direct) {
    return direct;
  }
  const metadata = record.metadata;
  if (typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)) {
    const meta = metadata as Record<string, unknown>;
    const metaSession = stringField(meta, 'session_id');
    if (metaSession) {
      return metaSession;
    }
    const userId = meta.user_id;
    if (typeof userId === 'string') {
      try {
        const parsed: unknown = JSON.parse(userId);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          return stringField(parsed as Record<string, unknown>, 'session_id');
        }
      } catch {
        // user_id is not JSON; nothing to extract.
      }
    }
  }
  return undefined;
}

/** Deterministic RFC 4122 UUID derived from the conversation identity. */
export function stableSessionId(seed: string): string {
  const bytes = Buffer.from(createHash('sha256').update(seed).digest().subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Resolves the conversation id used for upstream routing and prompt caching.
 *
 * Order, matching the upstream standards: the client's explicit session header, the agent
 * harness's native session header (OpenCode Go recognises several), the request body's
 * `session_id` / `prompt_cache_key`, then a stable id derived from the conversation's first
 * user message. A random id is the last resort so requests still satisfy OpenCode Go.
 */
export function resolveSession(input: SessionInput): SessionResolution {
  const explicit = headerValue(input.headers[SESSION_HEADER]);
  if (explicit) {
    return {
      sessionId: explicit,
      source: 'client',
      sourceHeader: SESSION_HEADER,
      sendOpencodeHeader: true,
      generated: false,
    };
  }

  for (const header of NATIVE_SESSION_HEADERS) {
    const native = headerValue(input.headers[header]);
    if (native) {
      return {
        sessionId: native,
        source: 'native',
        sourceHeader: header,
        sendOpencodeHeader: false,
        generated: false,
      };
    }
  }

  const fromBody = sessionIdFromBody(input.body);
  if (fromBody) {
    return {
      sessionId: fromBody,
      source: 'body',
      sendOpencodeHeader: true,
      generated: false,
    };
  }

  const firstUserText = extractTitle(input.body, 'responses');
  const seed = `${input.username ?? ''}\n${firstUserText}`;
  if (firstUserText || input.username) {
    return {
      sessionId: stableSessionId(seed),
      source: 'derived',
      sendOpencodeHeader: true,
      generated: true,
    };
  }

  return {
    sessionId: randomUUID(),
    source: 'generated',
    sendOpencodeHeader: true,
    generated: true,
  };
}
