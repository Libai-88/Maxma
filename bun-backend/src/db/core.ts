/**
 * db/core.ts — SQLite 核心（api/db/core.py 的 Bun 直译，阶段二 2.2）。
 *
 * 与 Python 版共享同一个 maxma.db：schema 迁移 SQL 原样保留（v1-v7），
 * WAL + busy_timeout 5000 + foreign_keys ON；迁移幂等（列存在检查）。
 * bun:sqlite 为同步 API，无需线程锁（单线程事件循环）。
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { Database } from "bun:sqlite";

import { getApiDataDir } from "../app-paths";

export function dbDir(): string {
  return getApiDataDir();
}

export function dbPath(): string {
  return path.join(getApiDataDir(), "maxma.db");
}

export const SCHEMA_VERSION = 17;

type Migration = string | ((conn: Database) => void);

function migrateV3AddPriority(conn: Database): void {
  // v3：providers 表新增 priority 列（幂等）
  const cols = (conn.query("PRAGMA table_info(providers)").all() as Array<{ name: string }>).map(
    (r) => r.name,
  );
  if (!cols.includes("priority")) {
    conn.exec("ALTER TABLE providers ADD COLUMN priority INTEGER NOT NULL DEFAULT 0");
  }
  conn.exec(
    "INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (3, julianday('now'))",
  );
}

function migrateV6AddClaimToken(conn: Database): void {
  // v6（已作废）：原为 automations 表补 claim_token 列。automation 面在 2026-11-12
  // 复核后整体删除（pi 没有调度器，也没有第二条自动化路线），v4 不再建该表，
  // 这里只保留版本号占位——迁移序号不能重排，否则老库会把后续迁移当成未执行。
  conn.exec(
    "INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (6, julianday('now'))",
  );
}

function migrateV12CoworkProjects(conn: Database): void {
  // v12：项目资产引用与定时任务的重启补跑/跳过策略。
  conn.exec(`CREATE TABLE IF NOT EXISTS cowork_project_assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      path TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'workspace',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES cowork_projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cowork_project_assets_project
      ON cowork_project_assets(project_id, created_at DESC);`);
  const scheduleCols = (conn.query("PRAGMA table_info(cowork_schedules)").all() as Array<{ name: string }>)
    .map((row) => row.name);
  const additions: Array<[string, string]> = [
    ["missed_policy", "TEXT NOT NULL DEFAULT 'skip'"],
    ["last_status", "TEXT"],
    ["last_error", "TEXT"],
    ["last_task_run_id", "TEXT"],
  ];
  for (const [name, definition] of additions) {
    if (!scheduleCols.includes(name)) {
      conn.exec(`ALTER TABLE cowork_schedules ADD COLUMN ${name} ${definition}`);
    }
  }
  conn.exec("INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (12, julianday('now'))");
}

function migrateV13CoworkFileBackups(conn: Database): void {
  // v13：工作区写入的回滚账本。每次把 staging 产物落到用户工作区前，
  // 都在数据目录留一份字节快照；恢复前再备份当前文件，避免“恢复”又变成静默覆盖。
  conn.exec(`CREATE TABLE IF NOT EXISTS cowork_file_backups (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      artifact_id TEXT,
      original_path TEXT NOT NULL,
      backup_path TEXT NOT NULL,
      sha256 TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT 'export',
      created_at TEXT NOT NULL,
      restored_at TEXT,
      FOREIGN KEY (task_id) REFERENCES cowork_tasks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cowork_file_backups_task_created
      ON cowork_file_backups(task_id, created_at DESC);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (13, julianday('now'));`);
}

function migrateV14CollabIntegrity(conn: Database): void {
  // v14：协作分享与快照的完整性。
  //
  // 1. `collab_shares.password_hash`：此前只存 `password_protected`（布尔），
  //    密码本体根本没落库——所以「设了密码」只体现在界面上，读取时无从校验。
  //    这里存 scrypt 派生值（`scrypt$<salt>$<hash>`，每行独立 salt）。
  // 2. `collab_snapshots.leaf_id`：此前 `content` 硬编码空串，快照存不下任何
  //    东西也无法恢复。改为记录会话树上的叶子条目 id——恢复时走引擎自带的
  //    分支导航（`navigate_tree`），条目原样保留（append-only），与 checkpoint
  //    同一机制。消息本体本来就在引擎的 JSONL 里，不在这里再存一份副本。
  //
  // 两列都幂等（PRAGMA 检查后 ALTER），老库升级不丢数据。
  //
  // 表本身可能根本不存在：collab 两张表是 v5 建的，而「老库一路升上来」的路径
  // 可以跳过 v5（`tests/llm-usage-migration.test.ts` 里的 v7 库就没有）。那种库
  // 没有分享/快照数据可修，直接放过——建表由 v5 负责，不在这里补。
  const columnNames = (table: string): string[] => {
    try {
      return (conn.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((r) => r.name);
    } catch {
      return [];
    }
  };

  const shareCols = columnNames("collab_shares");
  if (shareCols.length > 0 && !shareCols.includes("password_hash")) {
    conn.exec("ALTER TABLE collab_shares ADD COLUMN password_hash TEXT");
  }
  const snapCols = columnNames("collab_snapshots");
  if (snapCols.length > 0 && !snapCols.includes("leaf_id")) {
    conn.exec("ALTER TABLE collab_snapshots ADD COLUMN leaf_id TEXT");
  }
  conn.exec("INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (14, julianday('now'))");
}

function migrateV15MetricsSnapshots(conn: Database): void {
  // v15：运行指标快照从 metrics.ts 的自开连接迁到统一 schema。
  conn.exec(`
    CREATE TABLE IF NOT EXISTS metrics_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      uptime_seconds REAL,
      http_json TEXT,
      tools_json TEXT,
      llm_json TEXT,
      errors_json TEXT
    );
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (15, julianday('now'));`);
}

/**
 * v16：渠道健康状态与活动事件落库。
 *
 * 两者此前都只活在内存里：渠道健康存在 hook 的 useState，刷新即丢；
 * 活动记录是 1000 条环形缓冲，重启即失。用户排查「昨天那次失败」时无据可查。
 */
function migrateV16PersistentObservability(conn: Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS provider_health (
      provider_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'unknown',
      latency_ms INTEGER,
      detail TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      last_ok_at REAL,
      last_checked_at REAL NOT NULL,
      updated_at REAL NOT NULL DEFAULT (julianday('now'))
    );
    CREATE TABLE IF NOT EXISTS activity_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp REAL NOT NULL,
      category TEXT NOT NULL,
      event_type TEXT NOT NULL,
      session_id TEXT NOT NULL DEFAULT '',
      turn_id TEXT NOT NULL DEFAULT '',
      tool_name TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_activity_events_timestamp ON activity_events (timestamp);
    CREATE INDEX IF NOT EXISTS idx_activity_events_session ON activity_events (session_id);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (16, julianday('now'));`);
}

export const SCHEMA_MIGRATIONS: Migration[] = [
  // v1: 初始 schema
  // 路径白名单表（path_whitelist）已从此处删除：阶段二 cutover 连同 Python 执行层一起去掉了它，
  // 全仓没有任何读写方（见 docs/security-contract.md §3）。选择「就地改 v1」而非新增 drop 迁移：
  // initializeDatabase() 对已存在的库只跑 SCHEMA_MIGRATIONS.slice(current)，v1 永不重放，
  // 因此新库不再创建该表、老库保留一张零行空表（无读取方，零影响）；SCHEMA_VERSION 不动——
  // 不抬版本号就不会与并发工作项抢 v11，也不会打断既有用户的升级路径。
  `CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      applied_at REAL NOT NULL DEFAULT (julianday('now'))
    );
    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      provider_type TEXT NOT NULL DEFAULT 'openai',
      label TEXT NOT NULL,
      api_key TEXT NOT NULL DEFAULT '',
      base_url TEXT NOT NULL DEFAULT '',
      models TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      context_window INTEGER NOT NULL DEFAULT 256000,
      created_at REAL NOT NULL DEFAULT (julianday('now')),
      updated_at REAL NOT NULL DEFAULT (julianday('now'))
    );
    CREATE TABLE IF NOT EXISTS auth_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL,
      created_at REAL NOT NULL DEFAULT (julianday('now'))
    );
    CREATE TABLE IF NOT EXISTS event_hooks (
      hook_id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      hook_type TEXT NOT NULL DEFAULT '',
      config TEXT NOT NULL DEFAULT '{}',
      action TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at REAL NOT NULL DEFAULT (julianday('now')),
      last_triggered REAL,
      trigger_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS const_sessions (
      session_id TEXT PRIMARY KEY,
      const_name TEXT NOT NULL DEFAULT '',
      metadata TEXT NOT NULL DEFAULT '{}',
      messages BLOB,
      created_at REAL NOT NULL DEFAULT (julianday('now'))
    );
    CREATE TABLE IF NOT EXISTS maxma_blocker (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT ''
    );
    INSERT OR IGNORE INTO schema_version (version, applied_at)
    VALUES (1, julianday('now'));`,
  // v2: 运行时指标持久化
  `CREATE TABLE IF NOT EXISTS metrics_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      uptime_seconds REAL,
      http_json TEXT,
      tools_json TEXT,
      llm_json TEXT,
      errors_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_metrics_snapshots_ts ON metrics_snapshots(timestamp);
    CREATE TABLE IF NOT EXISTS metrics_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      event_type TEXT NOT NULL,
      name TEXT,
      latency_ms REAL,
      status TEXT,
      extra_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_metrics_events_type_ts ON metrics_events(event_type, timestamp);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (2, julianday('now'));`,
  // v3: providers.priority（幂等函数迁移）
  migrateV3AddPriority,
  // v4（已作废）：自动化调度器表。pi 没有定时/触发调度（引擎导出面与 docs 均无），
  // 也不存在第二条实现路线，功能与表一并删除。迁移序号保留，避免重排。
  `INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (4, julianday('now'));`,
  // v5: 协作功能
  `CREATE TABLE IF NOT EXISTS collab_shares (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      share_url TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT,
      revoked INTEGER NOT NULL DEFAULT 0,
      permission TEXT NOT NULL DEFAULT 'read',
      created_by TEXT NOT NULL DEFAULT 'current_user',
      password_protected INTEGER NOT NULL DEFAULT 0,
      access_count INTEGER NOT NULL DEFAULT 0,
      max_access INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_collab_shares_session ON collab_shares(session_id);
    CREATE TABLE IF NOT EXISTS collab_snapshots (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      turn_count INTEGER NOT NULL DEFAULT 0,
      context_usage TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_collab_snapshots_session ON collab_snapshots(session_id);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (5, julianday('now'));`,
  // v6: 自动化原子认领
  migrateV6AddClaimToken,
  // v7（已作废）：后台子任务持久化。子任务改由 pi SDK 的进程内会话执行
  // （kernel/subagent.ts），不再有 deferred run 记录可落库。序号保留。
  `INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (7, julianday('now'));`,
  // v8: 逐模型请求用量账本（不保存提示词或消息内容）
  `CREATE TABLE IF NOT EXISTS llm_usage_calls (
      id TEXT PRIMARY KEY,
      source_entry_id TEXT UNIQUE,
      session_id TEXT NOT NULL,
      turn_id TEXT,
      request_index INTEGER,
      kind TEXT NOT NULL,
      usage_source TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      occurred_at TEXT NOT NULL,
      duration_ms INTEGER,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cache_read_tokens INTEGER,
      cache_write_tokens INTEGER,
      cache_observation_status TEXT NOT NULL DEFAULT 'unknown',
      usage_status TEXT NOT NULL,
      cost_input REAL,
      cost_output REAL,
      cost_cache_read REAL,
      cost_cache_write REAL,
      cost_total REAL,
      cost_status TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_llm_usage_calls_occurred_at
      ON llm_usage_calls(occurred_at);
    CREATE INDEX IF NOT EXISTS idx_llm_usage_calls_provider_model_time
      ON llm_usage_calls(provider, model, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_llm_usage_calls_turn
      ON llm_usage_calls(session_id, turn_id, request_index);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (8, julianday('now'));`,
  // v9: 不含 prompt 正文的请求结构摘要与会话短期前缀指纹
  `ALTER TABLE llm_usage_calls ADD COLUMN request_shape_hash TEXT;
    ALTER TABLE llm_usage_calls ADD COLUMN prefix_fingerprint TEXT;
    ALTER TABLE llm_usage_calls ADD COLUMN fingerprint_epoch TEXT;
    CREATE INDEX IF NOT EXISTS idx_llm_usage_calls_fingerprint
      ON llm_usage_calls(session_id, fingerprint_epoch, prefix_fingerprint);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (9, julianday('now'));`,
  // v10: 行为偏好账本（不保存原始提示词，只保存短规则与统计）
  `CREATE TABLE IF NOT EXISTS evolution_rules (
      id TEXT PRIMARY KEY,
      rule_text TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'global',
      keywords_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'candidate',
      confidence REAL NOT NULL DEFAULT 0.5,
      evidence_count INTEGER NOT NULL DEFAULT 1,
      positive_count INTEGER NOT NULL DEFAULT 0,
      negative_count INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'explicit_user',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_evolution_rules_status_updated
      ON evolution_rules(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS evolution_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id TEXT,
      event_type TEXT NOT NULL,
      session_id TEXT,
      turn_id TEXT,
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_evolution_events_rule_time
      ON evolution_events(rule_id, created_at DESC);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (10, julianday('now'));`,
  // v11: Cowork 任务域。只追加新表，不改已有表；M1 只使用 tasks / runs / steps /
  // artifacts / approvals / task_events，projects 与 schedules 先建空壳给 M2/M3 复用。
  // 所有时间用 ISO-8601 TEXT（与 evolution 一致），事件 id 用全局自增做 SSE 游标。
  `CREATE TABLE IF NOT EXISTS cowork_projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      workspace_roots_json TEXT NOT NULL DEFAULT '[]',
      default_template_ids_json TEXT NOT NULL DEFAULT '[]',
      model_policy_json TEXT NOT NULL DEFAULT '{}',
      data_policy TEXT NOT NULL DEFAULT 'local_only',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cowork_tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      title TEXT NOT NULL,
      objective TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      workspace_root TEXT NOT NULL,
      staging_root TEXT NOT NULL,
      permission_mode TEXT NOT NULL DEFAULT 'ask',
      model_policy_json TEXT NOT NULL DEFAULT '{}',
      data_policy TEXT NOT NULL DEFAULT 'local_only',
      inputs_json TEXT NOT NULL DEFAULT '{}',
      session_id TEXT,
      schedule_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cowork_tasks_status_updated
      ON cowork_tasks(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS cowork_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'running',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      error TEXT,
      checkpoint_json TEXT NOT NULL DEFAULT '{}',
      usage_json TEXT NOT NULL DEFAULT '{}',
      FOREIGN KEY (task_id) REFERENCES cowork_tasks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cowork_runs_task_attempt
      ON cowork_runs(task_id, attempt DESC);
    CREATE TABLE IF NOT EXISTS cowork_steps (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      detail_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT,
      ended_at TEXT,
      FOREIGN KEY (run_id) REFERENCES cowork_runs(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cowork_steps_run_seq
      ON cowork_steps(run_id, seq);
    CREATE TABLE IF NOT EXISTS cowork_artifacts (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      run_id TEXT,
      kind TEXT NOT NULL,
      path TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      sha256 TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      template_id TEXT,
      status TEXT NOT NULL DEFAULT 'staged',
      sources_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES cowork_tasks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cowork_artifacts_task_created
      ON cowork_artifacts(task_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS cowork_approvals (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      run_id TEXT,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      decision_reason TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (task_id) REFERENCES cowork_tasks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cowork_approvals_task_status
      ON cowork_approvals(task_id, status, created_at DESC);
    CREATE TABLE IF NOT EXISTS cowork_schedules (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      cron TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      enabled INTEGER NOT NULL DEFAULT 1,
      next_run_at TEXT,
      last_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES cowork_tasks(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS cowork_task_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      run_id TEXT,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES cowork_tasks(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cowork_task_events_task_id
      ON cowork_task_events(task_id, id);
    INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (11, julianday('now'));`,
  // v12: Cowork 项目资产与定时策略（M3-B/C）。
  migrateV12CoworkProjects,
  // v13: Cowork 工作区写入的回滚账本（M4-C）。
  migrateV13CoworkFileBackups,
  // v14: 协作分享的密码派生值 + 快照的叶子指针。
  migrateV14CollabIntegrity,
  // v15: 运行指标快照。此前由 metrics.ts 自开连接时建表，缺 WAL/busy_timeout。
  migrateV15MetricsSnapshots,
  // v16: 渠道健康状态与活动事件落库。两者此前都只在内存里，重启即失。
  migrateV16PersistentObservability,
  `CREATE TABLE IF NOT EXISTS cowork_deck_submissions (
    artifact_id TEXT PRIMARY KEY REFERENCES cowork_artifacts(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL REFERENCES cowork_tasks(id) ON DELETE CASCADE,
    source_session_id TEXT NOT NULL,
    deck_id TEXT NOT NULL,
    deck_revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'returned', 'accepted')),
    return_reason TEXT,
    UNIQUE (source_session_id, deck_id, deck_revision)
  );
  CREATE INDEX IF NOT EXISTS idx_cowork_deck_submissions_task
    ON cowork_deck_submissions(task_id, deck_revision DESC);
  INSERT OR IGNORE INTO schema_version (version, applied_at) VALUES (17, julianday('now'));`,
];

let initializedForPath: string | null = null;

function openConnection(file: string): Database {
  const db = new Database(file);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA busy_timeout=5000");
  db.exec("PRAGMA foreign_keys=ON");
  return db;
}

/** 获取一个新连接（WAL + busy_timeout + foreign_keys，与 Python 版一致）。 */
export function getConnection(): Database {
  return openConnection(dbPath());
}

/** 进程内共享连接：记账等高频写不再每次 open/PRAGMA/close。 */
const sharedConnections = new Map<string, Database>();

export function getSharedConnection(file = dbPath()): Database {
  const existing = sharedConnections.get(file);
  if (existing) return existing;
  const db = openConnection(file);
  sharedConnections.set(file, db);
  return db;
}

export function closeSharedConnections(): void {
  for (const [file, db] of sharedConnections) {
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* 库不可写时直接关 */ }
    try { db.close(); } catch { /* 已关 */ }
    sharedConnections.delete(file);
  }
}

/**
 * 单次操作连接：用完即关。
 *
 * 观测类写入（活动事件、渠道健康）用它，而不是共享连接——
 * 共享连接会在整个进程生命周期里占着数据库文件，Windows 上导致
 * 临时数据目录无法删除（测试清理失败）、用户切换/迁移数据目录时也会被锁。
 */
export function withConnection<T>(fn: (db: Database) => T): T {
  const db = getConnection();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 初始化数据库：确保目录存在、按版本运行迁移（幂等；按 dbPath 失效重跑）。 */
export function initializeDatabase(): void {
  const currentPath = dbPath();
  if (initializedForPath === currentPath) return;
  fs.mkdirSync(dbDir(), { recursive: true });
  const conn = getConnection();
  try {
    const tableExists =
      conn
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_version'")
        .get() !== null;

    if (!tableExists) {
      for (const migration of SCHEMA_MIGRATIONS) {
        applyMigration(conn, migration);
      }
      console.info(`[db] Initialized new database at ${dbPath()}`);
    } else {
      const current = (
        conn.query("SELECT MAX(version) AS v FROM schema_version").get() as { v: number | null }
      ).v ?? 0;
      if (current < SCHEMA_VERSION) {
        // 迁移前留一致性快照：VACUUM INTO 不受 WAL 中未 checkpoint 数据影响。
        try {
          const backupDir = path.join(getApiDataDir(), "backups");
          fs.mkdirSync(backupDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          const target = path.join(backupDir, `maxma-before-m4-${stamp}.db`);
          const sqlTarget = target.replace(/'/g, "''");
          conn.exec(`VACUUM INTO '${sqlTarget}'`);
          console.info(`[db] migration backup -> ${target}`);
        } catch (err) {
          console.warn(`[db] migration backup failed (non-fatal): ${String(err)}`);
        }
        for (const migration of SCHEMA_MIGRATIONS.slice(current)) {
          applyMigration(conn, migration);
        }
        console.info(`[db] Migrated from v${current} to v${SCHEMA_VERSION}`);
      }
    }
    initializedForPath = currentPath;
    console.info(`[db] Database ready at ${dbPath()} (v${SCHEMA_VERSION})`);
  } finally {
    conn.close();
  }
}

function applyMigration(conn: Database, migration: Migration): void {
  if (typeof migration === "function") {
    migration(conn);
  } else {
    conn.exec(migration);
  }
}

/**
 * 事务执行：fn 内的所有写要么全提交要么全回滚（对齐 Python transaction()）。
 * 返回 fn 的返回值。
 */
export function withTransaction<T>(fn: (db: Database) => T): T {
  const conn = getConnection();
  try {
    conn.exec("BEGIN");
    const result = fn(conn);
    conn.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      conn.exec("ROLLBACK");
    } catch {
      // 连接可能已处于回滚状态
    }
    throw err;
  } finally {
    conn.close();
  }
}

/** 测试辅助：重置初始化标志（切临时数据目录后需重新迁移）。 */
export function resetDbInitForTest(): void {
  closeSharedConnections();
  initializedForPath = null;
}
