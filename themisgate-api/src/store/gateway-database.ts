import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { type ThemisGateConfig, themisgateConfigKey } from '../config/themisgate.config.js';

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS request_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    app TEXT NOT NULL,
    title TEXT NOT NULL,
    username TEXT NOT NULL,
    provider_model TEXT NOT NULL,
    path TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL,
    completion_tokens INTEGER NOT NULL,
    total_tokens INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    status INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_request_logs_created_at ON request_logs (created_at);
  CREATE INDEX IF NOT EXISTS idx_request_logs_app ON request_logs (app);
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY,
    email TEXT NOT NULL DEFAULT '',
    first_name TEXT NOT NULL DEFAULT '',
    last_name TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    admin INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    gateway_api_key_hash TEXT,
    gateway_api_key_prefix TEXT NOT NULL DEFAULT '',
    timezone TEXT NOT NULL DEFAULT 'UTC'
  );
  CREATE TABLE IF NOT EXISTS user_model_grants (
    username TEXT NOT NULL,
    model_id TEXT NOT NULL,
    PRIMARY KEY (username, model_id)
  );
  CREATE INDEX IF NOT EXISTS idx_user_model_grants_username ON user_model_grants (username);
  CREATE TABLE IF NOT EXISTS user_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_group_members (
    group_id TEXT NOT NULL,
    username TEXT NOT NULL,
    PRIMARY KEY (group_id, username)
  );
  CREATE INDEX IF NOT EXISTS idx_user_group_members_username ON user_group_members (username);
  CREATE TABLE IF NOT EXISTS user_group_model_grants (
    group_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    PRIMARY KEY (group_id, model_id)
  );
  CREATE TABLE IF NOT EXISTS user_usage_limits (
    username TEXT PRIMARY KEY,
    max_input_tokens INTEGER,
    max_output_tokens INTEGER,
    max_input_cache_tokens INTEGER,
    max_output_cache_tokens INTEGER,
    max_requests INTEGER,
    max_image_generation_requests INTEGER,
    max_image_processing_requests INTEGER
  );
  CREATE TABLE IF NOT EXISTS user_group_usage_limits (
    group_id TEXT PRIMARY KEY,
    max_input_tokens INTEGER,
    max_output_tokens INTEGER,
    max_input_cache_tokens INTEGER,
    max_output_cache_tokens INTEGER,
    max_requests INTEGER,
    max_image_generation_requests INTEGER,
    max_image_processing_requests INTEGER
  );
`;

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

function addColumnIfMissing(db: DatabaseSync, table: string, column: string, definition: string): void {
  if (!tableColumns(db, table).has(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrateSchema(db: DatabaseSync): void {
  addColumnIfMissing(db, 'request_logs', 'session_id', 'TEXT NOT NULL DEFAULT ""');
  addColumnIfMissing(db, 'request_logs', 'client_ip', 'TEXT NOT NULL DEFAULT ""');
  addColumnIfMissing(db, 'request_logs', 'input_cache_tokens', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'request_logs', 'output_cache_tokens', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'request_logs', 'image_generation', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'request_logs', 'image_processing', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'request_logs', 'request_json', 'TEXT NOT NULL DEFAULT ""');
  addColumnIfMissing(db, 'request_logs', 'response_capture', 'TEXT NOT NULL DEFAULT ""');
  addColumnIfMissing(db, 'users', 'timezone', "TEXT NOT NULL DEFAULT 'UTC'");
  db.exec('CREATE INDEX IF NOT EXISTS idx_request_logs_session_id ON request_logs (session_id)');
}

@Injectable()
export class GatewayDatabase implements OnModuleDestroy {
  readonly db: DatabaseSync;

  constructor(configService: ConfigService) {
    const { dbPath } = configService.getOrThrow<ThemisGateConfig>(themisgateConfigKey);
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA);
    migrateSchema(this.db);
  }

  onModuleDestroy(): void {
    this.db.close();
  }
}
