import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const activeStates =
  "('accepted','generating','checking','repairing','stopping')";
export type Project = {
  id: string;
  invite_id: string;
  title: string;
  current_version: string | null;
  requirements: string;
  clarified: number;
  baseline_revision: number;
};
export type Run = {
  id: string;
  project_id: string;
  base_version: string | null;
  status: string;
  prompt: string;
  request_key: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  workflow_branch_id?: string | null;
  workflow_node_id?: string | null;
};
export type Version = {
  id: string;
  project_id: string;
  number: number;
  parent_id: string | null;
  restored_from: string | null;
  html: string;
  requirements: string;
  summary: string;
  assumptions: string;
  created_at: string;
  title: string;
};

export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:")
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY, invite_id TEXT NOT NULL REFERENCES invites(id), expires_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, invite_id TEXT UNIQUE NOT NULL REFERENCES invites(id), title TEXT NOT NULL DEFAULT '我的第一个作品', current_version TEXT, requirements TEXT NOT NULL DEFAULT '', clarified INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), base_version TEXT, status TEXT NOT NULL, prompt TEXT NOT NULL, request_key TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(project_id, request_key));
      CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), role TEXT NOT NULL, content TEXT NOT NULL, run_id TEXT, version_id TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), number INTEGER NOT NULL, parent_id TEXT, restored_from TEXT, html TEXT NOT NULL, requirements TEXT NOT NULL, summary TEXT NOT NULL, assumptions TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', UNIQUE(project_id, number));
      CREATE TABLE IF NOT EXISTS run_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id), status TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS usage(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), model TEXT NOT NULL, reserved INTEGER NOT NULL, actual INTEGER, status TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_branches(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL, source_node_id TEXT, head_node_id TEXT, candidate_version_id TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_nodes(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), branch_id TEXT NOT NULL REFERENCES workflow_branches(id), parent_id TEXT, kind TEXT NOT NULL, status TEXT NOT NULL, prompt TEXT NOT NULL DEFAULT '', version_id TEXT, run_id TEXT, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_messages(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), branch_id TEXT NOT NULL REFERENCES workflow_branches(id), node_id TEXT NOT NULL REFERENCES workflow_nodes(id), role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_run ON runs(project_id) WHERE status IN ('accepted','generating','checking','repairing','stopping');
      CREATE INDEX IF NOT EXISTS event_run ON run_events(run_id,seq);
      CREATE INDEX IF NOT EXISTS message_project ON messages(project_id,created_at);
      CREATE INDEX IF NOT EXISTS usage_created ON usage(created_at);
    `);
    if (
      !this.all<{ name: string }>("PRAGMA table_info(versions)").some(
        (column) => column.name === "title",
      )
    )
      this.db.exec(
        "ALTER TABLE versions ADD COLUMN title TEXT NOT NULL DEFAULT ''",
      );
    const addColumn = (table: string, name: string, declaration: string) => {
      if (!this.all<{ name: string }>(`PRAGMA table_info(${table})`).some((column) => column.name === name))
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
    };
    addColumn("projects", "baseline_revision", "INTEGER NOT NULL DEFAULT 0");
    addColumn("runs", "workflow_branch_id", "TEXT");
    addColumn("runs", "workflow_node_id", "TEXT");
    addColumn("versions", "branch_id", "TEXT");
    addColumn("versions", "source_node_id", "TEXT");
  }
  get<T>(sql: string, ...args: (string | number | null)[]): T | undefined {
    return this.db.prepare(sql).get(...args) as T | undefined;
  }
  all<T>(sql: string, ...args: (string | number | null)[]): T[] {
    return this.db.prepare(sql).all(...args) as T[];
  }
  exec(sql: string, ...args: (string | number | null)[]) {
    return this.db.prepare(sql).run(...args);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  invite() {
    const code = randomBytes(24).toString("base64url");
    const inviteId = id();
    this.transaction(() => {
      this.exec(
        "INSERT INTO invites(id,digest,created_at) VALUES(?,?,?)",
        inviteId,
        hash(code),
        now(),
      );
      this.exec(
        "INSERT INTO projects(id,invite_id) VALUES(?,?)",
        id(),
        inviteId,
      );
    });
    return code;
  }
  ensureWorkflow(projectId: string) {
    const baseline = this.get<{ current_version: string | null }>("SELECT current_version FROM projects WHERE id=?", projectId)?.current_version || null;
    let branch = this.get<{ id: string }>(
      "SELECT id FROM workflow_branches WHERE project_id=? ORDER BY created_at LIMIT 1",
      projectId,
    );
    if (!branch) {
      const branchId = id();
      const nodeId = id();
      this.transaction(() => {
        this.exec("INSERT INTO workflow_branches(id,project_id,name,candidate_version_id,created_at) VALUES(?,?,?,?,?)", branchId, projectId, "方案 A", baseline, now());
        this.exec("INSERT INTO workflow_nodes(id,project_id,branch_id,kind,status,version_id,created_at) VALUES(?,?,?,'root','ready',?,?)", nodeId, projectId, branchId, baseline, now());
        this.exec("UPDATE workflow_branches SET head_node_id=? WHERE id=?", nodeId, branchId);
      });
      branch = { id: branchId };
    }
    return branch.id;
  }
  event(runId: string, status: string, detail: string) {
    this.exec(
      "UPDATE runs SET status=?,updated_at=? WHERE id=?",
      status,
      now(),
      runId,
    );
    this.exec(
      "INSERT INTO run_events(run_id,status,detail,created_at) VALUES(?,?,?,?)",
      runId,
      status,
      detail,
      now(),
    );
  }
  message(
    projectId: string,
    role: string,
    content: string,
    runId: string | null = null,
    versionId: string | null = null,
  ) {
    this.exec(
      "INSERT INTO messages VALUES(?,?,?,?,?,?,?)",
      id(),
      projectId,
      role,
      content,
      runId,
      versionId,
      now(),
    );
  }
  interrupt() {
    for (const run of this.all<Run>(
      `SELECT * FROM runs WHERE status IN ${activeStates}`,
    )) {
      this.transaction(() => {
        this.event(
          run.id,
          "interrupted",
          "服务重启，任务已中断。已有版本已保留，可以重新提交。",
        );
        this.exec(
          "UPDATE runs SET error=? WHERE id=?",
          "服务重启，任务已中断。",
          run.id,
        );
        this.message(
          run.project_id,
          "assistant",
          "上次任务因服务重启中断，已有版本已保留。",
          run.id,
        );
      });
    }
  }
}
