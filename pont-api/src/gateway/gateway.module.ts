import { Module } from '@nestjs/common';

import { ModelCatalogService } from '../models/model-catalog.service.js';
import { ProviderCatalogModule } from '../providers/provider-catalog.module.js';
import { StoreModule } from '../store/store.module.js';
import { ModelRoutingService } from './model-routing.service.js';
import { ProviderProxyService } from './provider-proxy.service.js';
import { UnifiedGatewayController } from './unified-gateway.controller.js';
import { UpstreamAuthService } from './upstream-auth.service.js';

@Module({
  imports: [StoreModule, ProviderCatalogModule],
  controllers: [UnifiedGatewayController],
  providers: [ProviderProxyService, UpstreamAuthService, ModelCatalogService, ModelRoutingService],
  exports: [ProviderProxyService, UpstreamAuthService, ModelCatalogService, ModelRoutingService],
})
export class GatewayModule {}
