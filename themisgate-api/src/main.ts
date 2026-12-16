import 'reflect-metadata';

import { NestFactory } from '@nestjs/core';
import { HttpAdapterHost } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import express from 'express';
import { existsSync } from 'node:fs';

import { AppModule } from './app.module.js';
import { type ThemisGateConfig, themisgateConfigKey } from './config/themisgate.config.js';
import { ApiExceptionFilter } from './http/api-exception.filter.js';
import { isGatewayPath } from './http/api-exception.filter.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  app.use('/api/admin', express.json({ limit: '1mb' }));
  const config = app.get(ConfigService).getOrThrow<ThemisGateConfig>(themisgateConfigKey);
  if (config.webuiDist) {
    if (existsSync(config.webuiDist)) {
      app.use(express.static(config.webuiDist));
    } else {
      console.warn(`THEMISGATE_WEBUI_DIST is set but ${config.webuiDist} does not exist`);
    }
  }
  // Gateway paths are browser-friendly like OpenRouter (any origin, key-based auth). Admin and
  // WebUI routes keep the credentialed same-origin policy.
  app.enableCors((req, callback) => {
    if (isGatewayPath(req.originalUrl ?? req.url ?? '')) {
      callback(null, {
        origin: '*',
        credentials: false,
        methods: ['GET', 'POST', 'HEAD', 'OPTIONS'],
        exposedHeaders: ['x-opencode-session', 'x-generation-id', 'x-opencode-log-id', 'retry-after'],
        maxAge: 86400,
      });
      return;
    }
    // Extension clients (Themis) call the admin API with a Bearer token from a chrome-extension:// origin.
    if (req.headers.origin?.startsWith('chrome-extension://')) {
      callback(null, { origin: req.headers.origin, credentials: true });
      return;
    }
    callback(null, { origin: config.webuiOrigin, credentials: true });
  });
  // Gateway errors use the upstream API envelopes (OpenRouter / Anthropic) instead of Nest's.
  app.useGlobalFilters(new ApiExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  app.set('trust proxy', 1);
  await app.listen(config.port);
  console.log(`@themisgate/api listening on http://localhost:${config.port}`);
}

bootstrap().catch((error) => {
  console.error(error);
  process.exit(1);
});
