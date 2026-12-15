import { BadRequestException, type ArgumentsHost } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import {
  anthropicErrorBody,
  apiErrorBody,
  apiSkinForPath,
  messageFromUpstreamError,
  openRouterErrorBody,
  responsesErrorBody,
} from './api-error.js';
import { ApiExceptionFilter, isGatewayPath } from './api-exception.filter.js';

describe('apiSkinForPath', () => {
  it('identifies the three client-facing skins', () => {
    expect(apiSkinForPath('/api/v1/messages')).toBe('anthropic');
    expect(apiSkinForPath('/v1/messages/count_tokens')).toBe('anthropic');
    expect(apiSkinForPath('/api/v1/responses')).toBe('responses');
    expect(apiSkinForPath('/api/v1/chat/completions')).toBe('openrouter');
    expect(apiSkinForPath('/api/v1/embeddings')).toBe('openrouter');
    expect(apiSkinForPath('/api/v1/models')).toBe('openrouter');
  });
});

describe('error envelopes', () => {
  it('builds the OpenRouter numeric envelope with a typed error', () => {
    expect(openRouterErrorBody({ status: 401, message: 'Bad key' })).toEqual({
      error: { code: 401, message: 'Bad key', metadata: { error_type: 'authentication' } },
    });
  });

  it('builds Anthropic envelopes with Anthropic error types', () => {
    expect(anthropicErrorBody({ status: 400, message: 'bad' })).toEqual({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'bad',
        error_type: 'invalid_request',
      },
      request_id: null,
    });
    expect(anthropicErrorBody({ status: 401, message: 'bad' }).error).toMatchObject({
      type: 'authentication_error',
      error_type: 'authentication',
    });
    expect(anthropicErrorBody({ status: 429, message: 'slow' }).error).toMatchObject({
      type: 'rate_limit_error',
      error_type: 'rate_limit_exceeded',
    });
    expect(anthropicErrorBody({ status: 502, message: 'down' }).error).toMatchObject({
      type: 'api_error',
      error_type: 'provider_unavailable',
    });
    expect(anthropicErrorBody({ status: 503, message: 'busy' }).error).toMatchObject({
      type: 'overloaded_error',
      error_type: 'provider_overloaded',
    });
  });

  it('uses OpenAI error codes for Responses API client errors', () => {
    expect(responsesErrorBody({ status: 400, message: 'bad' })).toEqual({
      error: { code: 'invalid_prompt', message: 'bad' },
      metadata: { error_type: 'invalid_request' },
    });
    expect(responsesErrorBody({ status: 429, message: 'slow' })).toEqual({
      error: { code: 429, message: 'slow' },
      metadata: { error_type: 'rate_limit_exceeded' },
    });
  });

  it('dispatches by skin', () => {
    expect(apiErrorBody('anthropic', { status: 404, message: 'x' })).toHaveProperty('type', 'error');
    expect(apiErrorBody('responses', { status: 500, message: 'x' })).toHaveProperty('metadata.error_type', 'server');
    expect(apiErrorBody('openrouter', { status: 500, message: 'x' })).toHaveProperty('error.code', 500);
  });

  it('extracts messages from upstream error payloads', () => {
    expect(messageFromUpstreamError({ error: { message: 'upstream says no', type: 'x' } })).toBe('upstream says no');
    expect(messageFromUpstreamError({ error: 'nope' })).toBe('nope');
    expect(messageFromUpstreamError({ message: 'plain' })).toBe('plain');
    expect(messageFromUpstreamError('raw text')).toBe('raw text');
    expect(messageFromUpstreamError({})).toBeUndefined();
  });
});

function gatewayHost(url: string) {
  const req = { originalUrl: url, url, method: 'POST' };
  const res = {
    headersSent: false,
    statusCode: 0,
    body: undefined as unknown,
    ended: false,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    end() {
      this.ended = true;
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getArgByIndex: (index: number) => (index === 0 ? req : res),
    getType: () => 'http',
  } as unknown as ArgumentsHost;
  return { host, res };
}

describe('ApiExceptionFilter', () => {
  it('formats gateway errors in the Anthropic skin on /messages', () => {
    const { host, res } = gatewayHost('/api/v1/messages');
    new ApiExceptionFilter({} as never).catch(new BadRequestException('model missing'), host);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'model missing',
        error_type: 'invalid_request',
      },
      request_id: null,
    });
  });

  it('formats gateway errors in the OpenRouter skin on /chat/completions', () => {
    const { host, res } = gatewayHost('/v1/chat/completions?x=1');
    new ApiExceptionFilter({} as never).catch(new BadRequestException('bad body'), host);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: { code: 400, message: 'bad body', metadata: { error_type: 'invalid_request' } },
    });
  });

  it('masks unexpected 500 messages', () => {
    const { host, res } = gatewayHost('/api/v1/chat/completions');
    new ApiExceptionFilter({} as never).catch(new Error('secret internal detail'), host);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret internal detail');
    expect(res.body).toMatchObject({ error: { code: 500, message: 'Internal server error' } });
  });

  it('leaves non-gateway routes to Nest default handling', () => {
    const reply = vi.fn();
    const { host } = gatewayHost('/api/admin/login');
    new ApiExceptionFilter({ reply, isHeadersSent: () => false } as never).catch(
      new BadRequestException('admin'),
      host,
    );
    expect(reply).toHaveBeenCalledOnce();
  });

  it('ends the response when headers were already sent', () => {
    const { host, res } = gatewayHost('/api/v1/responses');
    res.headersSent = true;
    new ApiExceptionFilter({} as never).catch(new Error('late'), host);
    expect(res.ended).toBe(true);
  });

  it('recognises gateway paths', () => {
    expect(isGatewayPath('/api/v1/models')).toBe(true);
    expect(isGatewayPath('/v1/messages')).toBe(true);
    expect(isGatewayPath('/api/admin/users')).toBe(false);
    expect(isGatewayPath('/health')).toBe(false);
  });
});
