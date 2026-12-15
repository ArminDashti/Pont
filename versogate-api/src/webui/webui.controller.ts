import { Controller, Get, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { join } from 'node:path';

import { type VersoGateConfig, versogateConfigKey } from '../config/versogate.config.js';

@Controller()
export class WebuiController {
  constructor(private readonly configService: ConfigService) {}

  @Get('*')
  serve(@Res() res: Response): void {
    const config = this.configService.getOrThrow<VersoGateConfig>(versogateConfigKey);
    if (!config.webuiDist) {
      res.status(404).json({ message: 'Not Found', statusCode: 404 });
      return;
    }
    res.sendFile(join(config.webuiDist, 'index.html'));
  }
}
