import {
  createDefaultJobTrackerDefinition,
  createDefaultSampleRecords,
} from "../shared/appModel.js";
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
  adopted_at: string | null;
  app_mode: "app" | "html";
  app_definition: string | null;
  verification_report: string | null;
  branch_id: string | null;
  source_node_id: string | null;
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

type Value = string | number | null;
export abstract class Store {
  abstract get<T>(sql: string, ...args: Value[]): T | undefined;
  abstract all<T>(sql: string, ...args: Value[]): T[];
  abstract exec(sql: string, ...args: Value[]): { changes: number | bigint };
  abstract transaction<T>(fn: () => T): T;
  protected abstract schema(sql: string): void;
  protected initialize() {
    this
      .schema(`      CREATE TABLE IF NOT EXISTS auth_windows(digest TEXT PRIMARY KEY, since INTEGER NOT NULL, attempts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS auth_windows_since ON auth_windows(since);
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
      CREATE TABLE IF NOT EXISTS aux_usage(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS aux_usage_project_created ON aux_usage(project_id,created_at);
      CREATE TABLE IF NOT EXISTS workflow_messages(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), branch_id TEXT NOT NULL REFERENCES workflow_branches(id), node_id TEXT NOT NULL REFERENCES workflow_nodes(id), role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_run ON runs(project_id) WHERE status IN ('accepted','generating','checking','repairing','stopping');
      CREATE INDEX IF NOT EXISTS event_run ON run_events(run_id,seq);
      CREATE INDEX IF NOT EXISTS message_project ON messages(project_id,created_at);

 CREATE TABLE IF NOT EXISTS app_records(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, company TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS app_records_project ON app_records(project_id);
 CREATE TABLE IF NOT EXISTS app_tasks(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), record_id TEXT NOT NULL REFERENCES app_records(id), rule_id TEXT, task_kind TEXT NOT NULL, title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS app_tasks_project_record ON app_tasks(project_id,record_id);
 CREATE TABLE IF NOT EXISTS app_action_log(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), branch_id TEXT, record_id TEXT NOT NULL, record_title TEXT NOT NULL, field TEXT NOT NULL, old_value TEXT NOT NULL, new_value TEXT NOT NULL, view_mode TEXT NOT NULL, created_task_ids TEXT NOT NULL DEFAULT '[]', is_draft_trial INTEGER NOT NULL DEFAULT 0, reverted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS app_drafts(branch_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), definition_json TEXT NOT NULL, pending_rule_json TEXT, last_verification_json TEXT, updated_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS app_idempotency(project_id TEXT NOT NULL REFERENCES projects(id), request_key TEXT NOT NULL, scope TEXT NOT NULL, response_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(project_id, scope, request_key));
 CREATE INDEX IF NOT EXISTS usage_created ON usage(created_at);
    `);
    if (
      !this.all<{ name: string }>("PRAGMA table_info(versions)").some(
        (column) => column.name === "title",
      )
    )
      this.schema(
        "ALTER TABLE versions ADD COLUMN title TEXT NOT NULL DEFAULT ''",
      );
    const addColumn = (table: string, name: string, declaration: string) => {
      if (
        !this.all<{ name: string }>(`PRAGMA table_info(${table})`).some(
          (column) => column.name === name,
        )
      )
        this.schema(`ALTER TABLE ${table} ADD COLUMN ${name} ${declaration}`);
    };
    addColumn("invites", "kind", "TEXT NOT NULL DEFAULT 'invite'");
    addColumn("invites", "daily_limit", "INTEGER");
    addColumn("projects", "app_seeded", "INTEGER NOT NULL DEFAULT 0");
    addColumn("workflow_branches", "clarified", "INTEGER NOT NULL DEFAULT 0");
    addColumn("versions", "adopted_at", "TEXT");
    addColumn("versions", "app_mode", "TEXT NOT NULL DEFAULT 'html'");
    addColumn("versions", "app_definition", "TEXT");
    addColumn("versions", "verification_report", "TEXT");
    addColumn("projects", "baseline_revision", "INTEGER NOT NULL DEFAULT 0");
    addColumn("runs", "workflow_branch_id", "TEXT");
    addColumn("runs", "workflow_node_id", "TEXT");
    addColumn("versions", "branch_id", "TEXT");
    addColumn("versions", "source_node_id", "TEXT");
  }
  createGuest(dailyLimit: number) {
    const inviteId = id(),
      projectId = id();
    this.transaction(() => {
      this.exec(
        "INSERT INTO invites(id,digest,created_at,kind,daily_limit) VALUES(?,?,?,'guest',?)",
        inviteId,
        hash(randomBytes(32).toString("hex")),
        now(),
        dailyLimit,
      );
      this.exec(
        "INSERT INTO projects(id,invite_id) VALUES(?,?)",
        projectId,
        inviteId,
      );
    });
    return { inviteId, projectId };
  }
  ensureAppWorkspace(projectId: string, branchId: string) {
    this.transaction(() => {
      const branch = this.get<{ app_definition: string | null }>(
        "SELECT v.app_definition FROM workflow_branches b LEFT JOIN versions v ON v.id=b.candidate_version_id AND v.project_id=b.project_id WHERE b.id=? AND b.project_id=?",
        branchId,
        projectId,
      );
      if (!branch) throw Error("无效方案");
      this.exec(
        "INSERT OR IGNORE INTO app_drafts(branch_id,project_id,definition_json,updated_at) VALUES(?,?,?,?)",
        branchId,
        projectId,
        branch.app_definition ||
          JSON.stringify(createDefaultJobTrackerDefinition()),
        now(),
      );
      if (
        this.exec(
          "UPDATE projects SET app_seeded=1 WHERE id=? AND app_seeded=0",
          projectId,
        ).changes &&
        !this.get("SELECT id FROM app_records WHERE project_id=?", projectId)
      ) {
        for (const r of createDefaultSampleRecords())
          this.exec(
            "INSERT INTO app_records VALUES(?,?,?,?,?,?,?,1,?,?)",
            id(),
            projectId,
            r.title,
            r.company,
            r.role,
            r.status,
            r.notes,
            now(),
            now(),
          );
      }
    });
  }
  invite(code = randomBytes(24).toString("base64url")) {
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
    const baseline =
      this.get<{ current_version: string | null }>(
        "SELECT current_version FROM projects WHERE id=?",
        projectId,
      )?.current_version || null;
    let branch = this.get<{ id: string }>(
      "SELECT id FROM workflow_branches WHERE project_id=? ORDER BY created_at LIMIT 1",
      projectId,
    );
    if (!branch) {
      const branchId = id();
      const nodeId = id();
      this.transaction(() => {
        this.exec(
          "INSERT INTO workflow_branches(id,project_id,name,candidate_version_id,created_at) VALUES(?,?,?,?,?)",
          branchId,
          projectId,
          "方案 A",
          baseline,
          now(),
        );
        this.exec(
          "INSERT INTO workflow_nodes(id,project_id,branch_id,kind,status,version_id,created_at) VALUES(?,?,?,'root','ready',?,?)",
          nodeId,
          projectId,
          branchId,
          baseline,
          now(),
        );
        this.exec(
          "UPDATE workflow_branches SET head_node_id=? WHERE id=?",
          nodeId,
          branchId,
        );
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
