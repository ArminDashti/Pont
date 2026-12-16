import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { type UserGroupRecord, UserGroupsRepository } from '../store/user-groups.repository.js';
import { UsersRepository } from '../store/users.repository.js';

const MAX_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 500;

export interface UserGroupDetail extends UserGroupRecord {
  usernames: string[];
  modelIds: string[];
}

@Injectable()
export class UserGroupsService {
  constructor(
    private readonly groups: UserGroupsRepository,
    private readonly users: UsersRepository,
  ) {}

  list(): UserGroupDetail[] {
    return this.groups.list().map((group) => this.detail(group));
  }

  find(id: string): UserGroupDetail {
    const group = this.groups.findById(id);
    if (!group) {
      throw new NotFoundException(`Unknown group "${id}"`);
    }
    return this.detail(group);
  }

  listForUser(username: string): UserGroupRecord[] {
    return this.groups.listGroupsForUser(username);
  }

  modelIdsForUser(username: string): string[] {
    return this.groups.listModelIdsForUser(username);
  }

  create(body: unknown): UserGroupDetail {
    const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const name = this.parseText(record.name, 'name', MAX_NAME_LENGTH, true);
    const description = this.parseText(record.description, 'description', MAX_DESCRIPTION_LENGTH, false);
    const id = slugify(name);
    if (!id) {
      throw new BadRequestException('"name" must contain letters or numbers');
    }
    if (this.groups.findById(id)) {
      throw new ConflictException(`Group "${id}" already exists`);
    }
    const usernames = record.usernames === undefined ? undefined : this.parseUsernames(record.usernames);
    const modelIds = record.modelIds === undefined ? undefined : this.parseModelIds(record.modelIds);
    const group = this.groups.insert({ id, name, description, createdAt: new Date().toISOString() });
    if (usernames !== undefined) {
      this.groups.setMembers(id, usernames);
    }
    if (modelIds !== undefined) {
      this.groups.setModelIds(id, modelIds);
    }
    return this.detail(group);
  }

  update(id: string, body: unknown): UserGroupDetail {
    this.find(id);
    const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const name = this.parseText(record.name, 'name', MAX_NAME_LENGTH, true);
    const description = this.parseText(record.description, 'description', MAX_DESCRIPTION_LENGTH, false);
    const updated = this.groups.update(id, name, description);
    if (!updated) {
      throw new NotFoundException(`Unknown group "${id}"`);
    }
    return this.detail(updated);
  }

  delete(id: string): void {
    this.find(id);
    this.groups.delete(id);
  }

  setMembers(id: string, body: unknown): UserGroupDetail {
    this.find(id);
    const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    if (record.usernames === undefined) {
      throw new BadRequestException('"usernames" must be a string array');
    }
    this.groups.setMembers(id, this.parseUsernames(record.usernames));
    return this.find(id);
  }

  setModels(id: string, body: unknown): UserGroupDetail {
    this.find(id);
    const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    if (record.modelIds === undefined) {
      throw new BadRequestException('"modelIds" must be a string array');
    }
    this.groups.setModelIds(id, this.parseModelIds(record.modelIds));
    return this.find(id);
  }

  private detail(group: UserGroupRecord): UserGroupDetail {
    const usernames = this.groups.listMemberUsernames(group.id);
    return {
      ...group,
      memberCount: usernames.length,
      usernames,
      modelIds: this.groups.listModelIds(group.id),
    };
  }

  private parseText(raw: unknown, field: string, maxLength: number, required: boolean): string {
    if (raw === undefined && !required) {
      return '';
    }
    if (typeof raw !== 'string') {
      throw new BadRequestException(`"${field}" must be a string up to ${maxLength} characters`);
    }
    const value = raw.trim();
    if ((required && !value) || value.length > maxLength) {
      throw new BadRequestException(`"${field}" must be 1-${maxLength} characters`);
    }
    return value;
  }

  private parseUsernames(raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.some((value) => typeof value !== 'string')) {
      throw new BadRequestException('"usernames" must be a string array');
    }
    const usernames = [...new Set(raw.map((value) => value.trim()).filter(Boolean))];
    for (const username of usernames) {
      if (!this.users.findByUsername(username)) {
        throw new BadRequestException(`Unknown user "${username}"`);
      }
    }
    return usernames;
  }

  private parseModelIds(raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.some((value) => typeof value !== 'string')) {
      throw new BadRequestException('"modelIds" must be a string array');
    }
    return raw as string[];
  }
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
