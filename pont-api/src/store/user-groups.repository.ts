import { Injectable } from '@nestjs/common';

import { GatewayDatabase } from './gateway-database.js';

export interface UserGroupRecord {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  memberCount: number;
}

interface GroupRow {
  id: string;
  name: string;
  description: string;
  created_at: string;
  member_count: number;
}

@Injectable()
export class UserGroupsRepository {
  constructor(private readonly database: GatewayDatabase) {}

  list(): UserGroupRecord[] {
    const rows = this.database.db
      .prepare(
        `SELECT g.id, g.name, g.description, g.created_at,
                (SELECT COUNT(*) FROM user_group_members m WHERE m.group_id = g.id) AS member_count
         FROM user_groups g ORDER BY g.name COLLATE NOCASE`,
      )
      .all() as unknown as GroupRow[];
    return rows.map(toRecord);
  }

  findById(id: string): UserGroupRecord | undefined {
    const row = this.database.db
      .prepare(
        `SELECT g.id, g.name, g.description, g.created_at,
                (SELECT COUNT(*) FROM user_group_members m WHERE m.group_id = g.id) AS member_count
         FROM user_groups g WHERE g.id = ?`,
      )
      .get(id) as unknown as GroupRow | undefined;
    return row ? toRecord(row) : undefined;
  }

  insert(group: Omit<UserGroupRecord, 'memberCount'>): UserGroupRecord {
    this.database.db
      .prepare('INSERT INTO user_groups (id, name, description, created_at) VALUES (?, ?, ?, ?)')
      .run(group.id, group.name, group.description, group.createdAt);
    return { ...group, memberCount: 0 };
  }

  update(id: string, name: string, description: string): UserGroupRecord | undefined {
    this.database.db.prepare('UPDATE user_groups SET name = ?, description = ? WHERE id = ?').run(name, description, id);
    return this.findById(id);
  }

  delete(id: string): void {
    const db = this.database.db;
    db.prepare('DELETE FROM user_group_members WHERE group_id = ?').run(id);
    db.prepare('DELETE FROM user_group_model_grants WHERE group_id = ?').run(id);
    db.prepare('DELETE FROM user_group_usage_limits WHERE group_id = ?').run(id);
    db.prepare('DELETE FROM user_groups WHERE id = ?').run(id);
  }

  listMemberUsernames(groupId: string): string[] {
    const rows = this.database.db
      .prepare('SELECT username FROM user_group_members WHERE group_id = ? ORDER BY username COLLATE NOCASE')
      .all(groupId) as unknown as Array<{ username: string }>;
    return rows.map((row) => row.username);
  }

  listGroupsForUser(username: string): UserGroupRecord[] {
    const rows = this.database.db
      .prepare(
        `SELECT g.id, g.name, g.description, g.created_at,
                (SELECT COUNT(*) FROM user_group_members m WHERE m.group_id = g.id) AS member_count
         FROM user_groups g
         JOIN user_group_members m ON m.group_id = g.id
         WHERE m.username = ?
         ORDER BY g.name COLLATE NOCASE`,
      )
      .all(username) as unknown as GroupRow[];
    return rows.map(toRecord);
  }

  setMembers(groupId: string, usernames: string[]): string[] {
    const unique = [...new Set(usernames.map((name) => name.trim()).filter(Boolean))];
    const db = this.database.db;
    db.prepare('DELETE FROM user_group_members WHERE group_id = ?').run(groupId);
    const insert = db.prepare('INSERT INTO user_group_members (group_id, username) VALUES (?, ?)');
    for (const username of unique) {
      insert.run(groupId, username);
    }
    return unique.sort((a, b) => a.localeCompare(b));
  }

  listModelIds(groupId: string): string[] {
    const rows = this.database.db
      .prepare('SELECT model_id FROM user_group_model_grants WHERE group_id = ? ORDER BY model_id COLLATE NOCASE')
      .all(groupId) as unknown as Array<{ model_id: string }>;
    return rows.map((row) => row.model_id);
  }

  hasModelAssignment(groupId: string): boolean {
    const row = this.database.db
      .prepare('SELECT 1 AS n FROM user_group_model_grants WHERE group_id = ? LIMIT 1')
      .get(groupId) as unknown as { n: number } | undefined;
    return row !== undefined;
  }

  setModelIds(groupId: string, modelIds: string[]): string[] {
    const unique = [...new Set(modelIds.map((id) => id.trim()).filter(Boolean))];
    const db = this.database.db;
    db.prepare('DELETE FROM user_group_model_grants WHERE group_id = ?').run(groupId);
    const insert = db.prepare('INSERT INTO user_group_model_grants (group_id, model_id) VALUES (?, ?)');
    for (const modelId of unique) {
      insert.run(groupId, modelId);
    }
    return unique;
  }

  /** Union of model grants from every group the user belongs to. */
  listModelIdsForUser(username: string): string[] {
    const rows = this.database.db
      .prepare(
        `SELECT DISTINCT grants.model_id FROM user_group_model_grants grants
         JOIN user_group_members m ON m.group_id = grants.group_id
         WHERE m.username = ? ORDER BY grants.model_id COLLATE NOCASE`,
      )
      .all(username) as unknown as Array<{ model_id: string }>;
    return rows.map((row) => row.model_id);
  }
}

function toRecord(row: GroupRow): UserGroupRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at,
    memberCount: row.member_count,
  };
}
