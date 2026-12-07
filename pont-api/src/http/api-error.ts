/**
 * Error envelopes for the three client-facing API skins, following the upstream formats:
 *
 * - OpenRouter (`/chat/completions`, `/embeddings`, catalog endpoints):
 *   `{ "error": { "code": <number>, "message": string, "metadata"?: { "error_type": string } } }`
 * - OpenRouter Responses (`/responses`): OpenAI-shaped `error.code`, plus `error_type`
 * - Anthropic Messages (`/messages`):
 *   `{ "type": "error", "error": { "type", "message", "error_type" }, "request_id": null }`
 *
 * `error_type` uses OpenRouter's stable typed-error vocabulary on every skin.
 * https://openrouter.ai/docs/api_reference/errors-and-debugging
 */

export type ApiSkin = 'openrouter' | 'responses' | 'anthropic';

export type ApiErrorType =
  | 'authentication'
  | 'billing'
  | 'permission_denied'
  | 'payment_required'
  | 'invalid_request'
  | 'invalid_prompt'
  | 'not_found'
  | 'payload_too_large'
  | 'unprocessable'
  | 'rate_limit_exceeded'
  | 'provider_overloaded'
  | 'provider_unavailable'
  | 'timeout'
  | 'server';

export interface ApiErrorInput {
  status: number;
  message: string;
  /** Override the typed error code derived from the status. */
  errorType?: ApiErrorType;
  metadata?: Record<string, unknown>;
}

interface ErrorMapping {
  errorType: ApiErrorType;
  anthropicType: string;
  responsesCode: string;
}

/** HTTP status → typed error + per-skin native code, per the OpenRouter error documentation. */
export function errorMapping(status: number): ErrorMapping {
  switch (status) {
    case 400:
      return { errorType: 'invalid_request', anthropicType: 'invalid_request_error', responsesCode: 'invalid_prompt' };
    case 401:
      return { errorType: 'authentication', anthropicType: 'authentication_error', responsesCode: 'server_error' };
    case 402:
      return { errorType: 'payment_required', anthropicType: 'billing_error', responsesCode: 'server_error' };
    case 403:
      return { errorType: 'permission_denied', anthropicType: 'permission_error', responsesCode: 'permission_denied' };
    case 404:
      return { errorType: 'not_found', anthropicType: 'not_found_error', responsesCode: 'server_error' };
    case 408:
      return { errorType: 'timeout', anthropicType: 'overloaded_error', responsesCode: 'server_error' };
    case 413:
      return { errorType: 'payload_too_large', anthropicType: 'request_too_large', responsesCode: 'server_error' };
    case 422:
      return { errorType: 'unprocessable', anthropicType: 'invalid_request_error', responsesCode: 'invalid_prompt' };
    case 429:
      return { errorType: 'rate_limit_exceeded', anthropicType: 'rate_limit_error', responsesCode: 'rate_limit_exceeded' };
    case 502:
      return { errorType: 'provider_unavailable', anthropicType: 'api_error', responsesCode: 'server_error' };
    case 503:
      return { errorType: 'provider_overloaded', anthropicType: 'overloaded_error', responsesCode: 'server_error' };
    case 504:
      return { errorType: 'timeout', anthropicType: 'api_error', responsesCode: 'server_error' };
    case 529:
      return { errorType: 'provider_overloaded', anthropicType: 'overloaded_error', responsesCode: 'server_error' };
    default:
      return { errorType: 'server', anthropicType: 'api_error', responsesCode: 'server_error' };
  }
}

/** Which client-facing skin a gateway path (or bare path suffix) speaks. */
export function apiSkinForPath(path: string): ApiSkin {
  const clean = path.split('?')[0]!.replace(/\/+$/, '');
  if (/(^|\/)messages(\/count_tokens)?$/.test(clean)) {
    return 'anthropic';
  }
  if (/(^|\/)responses$/.test(clean)) {
    return 'responses';
  }
  return 'openrouter';
}

/** OpenRouter's numeric error envelope (chat completions, embeddings, catalog endpoints). */
export function openRouterErrorBody(input: ApiErrorInput): Record<string, unknown> {
  const mapping = errorMapping(input.status);
  const errorType = input.errorType ?? mapping.errorType;
  const metadata: Record<string, unknown> = { error_type: errorType, ...input.metadata };
  return { error: { code: input.status, message: input.message, metadata } };
}

/** Responses API envelope: OpenAI `error.code` on 400s, numeric otherwise (as OpenRouter does). */
export function responsesErrorBody(input: ApiErrorInput): Record<string, unknown> {
  const mapping = errorMapping(input.status);
  const errorType = input.errorType ?? mapping.errorType;
  if (input.status === 400 || input.status === 422) {
    return {
      error: { code: mapping.responsesCode, message: input.message },
      metadata: { error_type: errorType, ...input.metadata },
    };
  }
  return { error: { code: input.status, message: input.message }, metadata: { error_type: errorType, ...input.metadata } };
}

/** Anthropic Messages error envelope. */
export function anthropicErrorBody(input: ApiErrorInput): Record<string, unknown> {
  const mapping = errorMapping(input.status);
  return {
    type: 'error',
    error: {
      type: mapping.anthropicType,
      message: input.message,
      error_type: input.errorType ?? mapping.errorType,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    },
    request_id: null,
  };
}

export function apiErrorBody(skin: ApiSkin, input: ApiErrorInput): Record<string, unknown> {
  switch (skin) {
    case 'anthropic':
      return anthropicErrorBody(input);
    case 'responses':
      return responsesErrorBody(input);
    case 'openrouter':
      return openRouterErrorBody(input);
  }
}

/** Rebuilds a typed error envelope from an upstream error payload, for bridged responses. */
export function messageFromUpstreamError(payload: unknown): string | undefined {
  if (typeof payload === 'string' && payload.trim()) {
    return payload.trim().slice(0, 2000);
  }
  if (typeof payload !== 'object' || payload === null) {
    return undefined;
  }
  const record = payload as Record<string, unknown>;
  const error = record.error;
  if (typeof error === 'string' && error.trim()) {
    return error.trim();
  }
  if (typeof error === 'object' && error !== null) {
    const nested = error as Record<string, unknown>;
    if (typeof nested.message === 'string' && nested.message.trim()) {
      return nested.message.trim();
    }
  }
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  return undefined;
}
