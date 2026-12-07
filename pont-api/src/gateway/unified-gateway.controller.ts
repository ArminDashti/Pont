import { Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';

import { ProviderProxyService } from './provider-proxy.service.js';

/**
 * One endpoint for every provider: the model id picks the upstream, and both Pont ids
 * (`openrouter-…`, `opencode-…`) and native upstream ids are accepted. Served on
 * `/api/v1/...` and, like OpenCode Go, on `/v1/...`.
 */
@Controller(['api/v1', 'v1'])
export class UnifiedGatewayController {
  constructor(private readonly proxy: ProviderProxyService) {}

  @Get('models')
  async models(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyUnifiedModels(req, res);
  }

  @Get('models/user')
  async userModels(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyUnifiedModels(req, res);
  }

  @Get('models/count')
  async modelsCount(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyUnifiedModelsCount(req, res);
  }

  @Get('models/:author/:slug/endpoints')
  async modelEndpoints(
    @Req() req: Request,
    @Res() res: Response,
    @Param('author') author: string,
    @Param('slug') slug: string,
  ): Promise<void> {
    await this.proxy.proxyOpenRouterGet(
      req,
      res,
      `/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`,
    );
  }

  @Get('providers')
  async providers(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyOpenRouterGet(req, res, '/providers');
  }

  @Get('endpoints/zdr')
  async zdrEndpoints(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyOpenRouterGet(req, res, '/endpoints/zdr');
  }

  @Get('generation')
  async generation(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyOpenRouterGet(req, res, '/generation');
  }

  @Post('chat/completions')
  async chatCompletions(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyRoutedCompletion(req, res, 'chat/completions');
  }

  @Post('responses')
  async responses(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyRoutedCompletion(req, res, 'responses');
  }

  @Post('messages')
  async messages(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyRoutedCompletion(req, res, 'messages');
  }

  @Post('messages/count_tokens')
  async messagesCountTokens(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyRoutedCompletion(req, res, 'messages/count_tokens');
  }

  @Post('embeddings')
  async embeddings(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.proxy.proxyRoutedCompletion(req, res, 'embeddings');
  }
}
