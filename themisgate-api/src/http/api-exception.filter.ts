import { type ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Request, Response } from 'express';

import { apiErrorBody, apiSkinForPath } from './api-error.js';

/** Paths whose errors must use the upstream API envelopes instead of Nest's default shape. */
export function isGatewayPath(url: string): boolean {
  const path = url.split('?')[0] ?? '';
  return /^\/(api\/)?v1(\/|$)/.test(path);
}

function statusAndMessage(exception: unknown): { status: number; message: string } {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    if (typeof response === 'string') {
      return { status, message: response };
    }
    if (typeof response === 'object' && response !== null) {
      const raw = (response as Record<string, unknown>).message;
      if (typeof raw === 'string' && raw.trim()) {
        return { status, message: raw };
      }
      if (Array.isArray(raw)) {
        const joined = raw.filter((item): item is string => typeof item === 'string').join('; ');
        if (joined) {
          return { status, message: joined };
        }
      }
      const error = (response as Record<string, unknown>).error;
      if (typeof error === 'string' && error.trim()) {
        return { status, message: error };
      }
    }
    return { status, message: exception.message };
  }
  return { status: 500, message: 'Internal server error' };
}

/**
 * Formats gateway errors in the client's API skin (OpenRouter or Anthropic), while leaving
 * admin and WebUI routes on Nest's default error handling.
 */
@Catch()
export class ApiExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  override catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const url = request.originalUrl ?? request.url ?? '';
    if (!isGatewayPath(url)) {
      super.catch(exception, host);
      return;
    }

    const { status, message } = statusAndMessage(exception);
    if (status >= 500) {
      this.logger.error(
        `${request.method} ${url.split('?')[0]} failed: ${exception instanceof Error ? exception.stack : String(exception)}`,
      );
    }
    const skin = apiSkinForPath(url);
    const body = apiErrorBody(skin, {
      status,
      message: status >= 500 && !(exception instanceof HttpException) ? 'Internal server error' : message,
    });

    const response = http.getResponse<Response>();
    if (response.headersSent) {
      response.end();
      return;
    }
    response.status(status).json(body);
  }
}
