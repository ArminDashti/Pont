import { BadRequestException, Injectable } from '@nestjs/common';

import { parseThemisGateModelId } from '../models/themisgate-model-id.js';
import type { ProviderId } from '../providers/provider-definitions.js';
import { SettingsRepository } from '../store/settings.repository.js';
import { UserGroupsRepository } from '../store/user-groups.repository.js';
import { UserModelsRepository } from '../store/user-models.repository.js';

const STORAGE_KEY = 'eligible-models.enabled';

export interface EligibleModelRow {
  id: string;
  providerId: ProviderId;
  enabled: boolean;
}

/** Gateway allowlist for ThemisGate model ids; unset means OpenCode Go only. */
@Injectable()
export class EligibleModelsService {
  constructor(
    private readonly settings: SettingsRepository,
    private readonly userModels: UserModelsRepository,
    private readonly userGroups?: UserGroupsRepository,
  ) {}

  private explicitEnabled(): string[] | null {
    const raw = this.settings.get(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as string[];
  }

  isEnabled(modelId: string): boolean {
    const id = modelId.trim();
    const parsed = parseThemisGateModelId(id);
    if (!parsed) {
      return false;
    }
    const explicit = this.explicitEnabled();
    if (!explicit) {
      return parsed.providerId === 'opencode-go';
    }
    return explicit.includes(id);
  }

  /**
   * Gateway allowlist plus optional per-user grant list (unset user grant = all gateway-eligible).
   * Group grants are additive: a model granted to any of the user's groups is allowed, but groups
   * never narrow the direct grant (or the inherit-all default).
   */
  isEnabledForUser(username: string, modelId: string): boolean {
    if (!this.isEnabled(modelId)) {
      return false;
    }
    const id = modelId.trim();
    if (this.userGroups?.listModelIdsForUser(username).includes(id)) {
      return true;
    }
    if (!this.userModels.hasAssignment(username)) {
      return true;
    }
    return this.userModels.listModelIds(username).includes(id);
  }

  assertEligible(modelId: string | undefined): void {
    if (!modelId?.trim()) {
      return;
    }
    if (!parseThemisGateModelId(modelId)) {
      return;
    }
    if (!this.isEnabled(modelId)) {
      throw new BadRequestException('Model is not eligible for this gateway');
    }
  }

  assertEligibleForUser(username: string, modelId: string | undefined): void {
    if (!modelId?.trim()) {
      return;
    }
    if (!parseThemisGateModelId(modelId)) {
      return;
    }
    if (!this.isEnabledForUser(username, modelId)) {
      throw new BadRequestException('Model is not allowed for this user');
    }
  }

  hasExplicitAllowlist(): boolean {
    return this.explicitEnabled() !== null;
  }

  gatewayEligibility(catalog: Array<{ id: string; providerId: ProviderId }>): {
    explicit: boolean;
    models: EligibleModelRow[];
  } {
    return {
      explicit: this.hasExplicitAllowlist(),
      models: this.rowsForCatalog(catalog),
    };
  }

  setEnabled(modelIds: string[]): string[] {
    const unique = [...new Set(modelIds.map((id) => id.trim()).filter(Boolean))];
    this.settings.set(STORAGE_KEY, JSON.stringify(unique));
    return unique;
  }

  private rowsForCatalog(catalog: Array<{ id: string; providerId: ProviderId }>): EligibleModelRow[] {
    const explicit = this.explicitEnabled();
    return catalog.map((row) => ({
      id: row.id,
      providerId: row.providerId,
      enabled: explicit ? explicit.includes(row.id) : row.providerId === 'opencode-go',
    }));
  }

  rowsForUserCatalog(username: string, catalog: Array<{ id: string; providerId: ProviderId }>): EligibleModelRow[] {
    const gatewayRows = this.rowsForCatalog(catalog);
    const groupGranted = new Set(this.userGroups?.listModelIdsForUser(username) ?? []);
    if (!this.userModels.hasAssignment(username)) {
      return gatewayRows;
    }
    const granted = new Set(this.userModels.listModelIds(username));
    return gatewayRows.map((row) => ({
      ...row,
      enabled: row.enabled && (granted.has(row.id) || groupGranted.has(row.id)),
    }));
  }

  userAssignmentCustomized(username: string): boolean {
    return this.userModels.hasAssignment(username);
  }

  setUserEnabled(username: string, modelIds: string[]): string[] {
    const unique = [...new Set(modelIds.map((id) => id.trim()).filter(Boolean))];
    for (const modelId of unique) {
      if (!parseThemisGateModelId(modelId)) {
        throw new BadRequestException(`Unknown model id "${modelId}"`);
      }
      if (!this.isEnabled(modelId)) {
        throw new BadRequestException(`Model "${modelId}" is not enabled on this gateway`);
      }
    }
    return this.userModels.setModelIds(username, unique);
  }
}
