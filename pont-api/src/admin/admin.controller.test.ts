import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';

import { pontConfigKey } from '../config/pont.config.js';
import { ProviderRegistry } from '../providers/provider-registry.service.js';
import { ProviderKeysService } from '../settings/provider-keys.service.js';
import { UsageLimitsService } from '../settings/usage-limits.service.js';
import { UserGroupsService } from '../settings/user-groups.service.js';
import { UsersService } from '../settings/users.service.js';
import { BootstrapService } from '../store/bootstrap.service.js';
import { GatewayDatabase } from '../store/gateway-database.js';
import { UsageLimitsRepository } from '../store/usage-limits.repository.js';
import { UserGroupsRepository } from '../store/user-groups.repository.js';
import { RequestLogRepository } from '../store/request-log.repository.js';
import { SettingsRepository } from '../store/settings.repository.js';
import { UserModelsRepository } from '../store/user-models.repository.js';
import { UsersRepository } from '../store/users.repository.js';
import { AdminController } from './admin.controller.js';
import { AdminSessionService } from './admin-session.service.js';

function configService(): ConfigService {
  return {
    get: () => undefined,
    getOrThrow: (key: string) => {
      if (key !== pontConfigKey) {
        throw new Error(key);
      }
      return {
        upstreamBaseUrl: 'https://opencode.ai/inference/go',
        opencodeZenBaseUrl: 'https://opencode.ai/zen/v1',
        dbPath: ':memory:',
        userAgent: 'pont/test',
        port: 0,
        webuiOrigin: 'http://127.0.0.1',
      };
    },
  } as unknown as ConfigService;
}

describe('admin API', () => {
  it('logs in and stores a provider key', async () => {
    const database = new GatewayDatabase(configService());
    const settings = new SettingsRepository(database);
    const usersRepo = new UsersRepository(database);
    await new BootstrapService(usersRepo, settings).onModuleInit();
    const registry = new ProviderRegistry(configService());
    const keys = new ProviderKeysService(configService(), settings, registry);
    const sessions = new AdminSessionService();
    const userGroups = new UserGroupsService(new UserGroupsRepository(database), usersRepo);
    const usageLimits = new UsageLimitsService(new UsageLimitsRepository(database), usersRepo, new UserGroupsRepository(database));
    const controller = new AdminController(
      sessions,
      new UsersService(usersRepo, new UserModelsRepository(database), settings),
      new UserModelsRepository(database),
      new RequestLogRepository(database),
      keys,
      registry,
      configService(),
      userGroups,
      usageLimits,
    );

    let cookie = '';
    const res = {
      cookie: (_name: string, token: string) => {
        cookie = `pont_admin=${token}`;
      },
    } as unknown as Response;
    const login = await controller.login({ username: 'admin@pont.local', password: 'admin@pont.local' }, res);
    expect(login).toMatchObject({ username: 'admin', email: 'admin@pont.local' });
    expect(login.token).toBeTruthy();

    // Extension clients authenticate with the Bearer token instead of the cookie.
    const bearerReq = { headers: { authorization: `Bearer ${login.token}` } } as Request;
    expect(controller.session(bearerReq)).toMatchObject({ username: 'admin', email: 'admin@pont.local' });

    const req = { headers: { cookie } } as Request;
    const saved = controller.setKey(req, 'openai', { apiKey: 'sk-test-openai-key-value' });
    expect(saved).toMatchObject({ id: 'openai', source: 'settings' });
    expect(saved.maskedKey?.startsWith('sk-t')).toBe(true);

    const cleared = controller.setKey(req, 'openai', { apiKey: '' });
    expect(cleared.source).toBe('none');

    expect(controller.session(req)).toMatchObject({
      username: 'admin',
      email: 'admin@pont.local',
      fullName: 'Pont Admin',
    });

    const created = await controller.createUser(req, {
      username: 'member',
      email: 'member@pont.local',
      password: 'member-pass',
      firstName: 'Member',
      lastName: 'One',
      enabled: true,
      admin: false,
    });
    expect(created.user).toEqual({ username: 'member', email: 'member@pont.local' });
    expect(created.gatewayApiKey.startsWith('pont_sk_')).toBe(true);

    const updated = controller.setEnabled(req, res, 'member', {
      fullName: 'Member Two',
      email: 'member.two@pont.local',
    });
    expect(updated).toMatchObject({ fullName: 'Member Two', email: 'member.two@pont.local' });

    expect(controller.userModelsList(req, 'member')).toEqual({
      modelIds: [],
      customized: false,
      groupModelIds: [],
    });
    controller.setUserModels(req, 'member', { modelIds: ['ocg-claude-haiku-5-5'] });
    expect(controller.userModelsList(req, 'member')).toEqual({
      modelIds: ['ocg-claude-haiku-5-5'],
      customized: true,
      groupModelIds: [],
    });

    const group = controller.createGroup(req, {
      name: 'Dev Team',
      description: 'Builders',
      usernames: ['member'],
      modelIds: ['ocg-kimi-k3'],
    });
    expect(group).toMatchObject({
      id: 'dev-team',
      name: 'Dev Team',
      memberCount: 1,
      usernames: ['member'],
      modelIds: ['ocg-kimi-k3'],
    });
    expect(controller.listGroups(req).groups.map((row) => row.id)).toEqual(['dev-team']);
    expect(controller.listUsers(req).users.find((row) => row.username === 'member')?.groups).toEqual([
      { id: 'dev-team', name: 'Dev Team' },
    ]);
    expect(controller.userModelsList(req, 'member').groupModelIds).toEqual(['ocg-kimi-k3']);

    expect(controller.setGroupMembers(req, 'dev-team', { usernames: [] }).usernames).toEqual([]);
    expect(controller.setGroupModels(req, 'dev-team', { modelIds: [] }).modelIds).toEqual([]);

    const userLimits = controller.setUserLimits(req, 'member', { maxInputTokens: 1000, maxRequests: 5 });
    expect(userLimits.limits).toMatchObject({ maxInputTokens: 1000, maxRequests: 5, maxOutputTokens: null });
    expect(controller.userLimits(req, 'member').limits.maxInputTokens).toBe(1000);
    expect(controller.listUsers(req).users.find((row) => row.username === 'member')?.limits.maxInputTokens).toBe(1000);
    expect(controller.listUsers(req).users.find((row) => row.username === 'member')?.usage.requests).toBe(0);
    expect(() => controller.setUserLimits(req, 'member', { maxInputTokens: -1 })).toThrow(/non-negative/);

    const groupLimits = controller.setGroupLimits(req, 'dev-team', { maxImageProcessingRequests: 0 });
    expect(groupLimits.limits.maxImageProcessingRequests).toBe(0);
    expect(controller.getGroup(req, 'dev-team').limits.maxImageProcessingRequests).toBe(0);
    expect(controller.updateGroup(req, 'dev-team', { name: 'Builders', description: 'Renamed' })).toMatchObject({
      id: 'dev-team',
      name: 'Builders',
    });
    expect(controller.removeGroup(req, 'dev-team')).toEqual({ ok: true });
    expect(controller.listGroups(req).groups).toEqual([]);

    const logsRepo = new RequestLogRepository(database);
    logsRepo.insert({
      createdAt: new Date(),
      app: 'agent',
      title: 'stats reset test',
      username: 'member',
      providerModel: 'ocg-kimi-k3',
      path: '/api/v1/chat/completions',
      sessionId: 'reset-session',
      clientIp: '127.0.0.1',
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      inputCacheTokens: 0,
      outputCacheTokens: 0,
      durationMs: 12,
      status: 200,
      requestJson: '{}',
      responseCapture: '',
    });
    expect(controller.listUsers(req).users.find((row) => row.username === 'member')).toMatchObject({
      calls: 1,
      promptTokens: 10,
      completionTokens: 5,
    });
    expect(controller.resetUserStats(req, 'member')).toEqual({ ok: true, deleted: 1 });
    expect(controller.listUsers(req).users.find((row) => row.username === 'member')).toMatchObject({
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      usage: expect.objectContaining({ requests: 0, inputTokens: 0, outputTokens: 0 }),
    });
    expect(() => controller.resetUserStats(req, 'ghost')).toThrow(/Unknown user/);
  });
});
