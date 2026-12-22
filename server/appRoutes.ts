import { discover } from "./discovery.js";
import { topics, signals, type Topic } from "../shared/discovery.js";
import type express from "express";
import { z } from "zod";
import { id, now, type Project } from "./store.js";
import { Runner, HttpError } from "./runner.js";
import { decideWithJev, jevRequestSchema } from "./jev.js";
import {
  automationRuleSchema,
  appDefinitionSchema,
  evaluateRulesOnStatusChange,
  verifyAppDefinition,
  viewModeSchema,
  type AppRecord,
  type AppTask,
  type BusinessAction,
  type AutomationRule,
  type AppDefinition,
} from "../shared/appModel.js";

const key = z.string().trim().min(1).max(200);
const common = { branchId: key.optional(), requestKey: key.optional() };
export function mountAppRoutes(
  app: express.Express,
  runner: Runner,
  raw: express.RequestHandler,
) {
  const { store: s, config } = runner;
  let active = 0;
  const windows = new Map<string, number[]>();
  let nextSweep = 0;
  function rateLimit(p: Project) {
    const time = Date.now();
    if (time >= nextSweep) {
      for (const [projectId, times] of windows)
        if (times[times.length - 1] <= time - 60000) windows.delete(projectId);
      nextSweep = time + 60000;
    }
    const recent = (windows.get(p.id) ?? []).filter((t) => t > time - 60000);
    if (recent.length >= 60)
      throw new HttpError(429, "请求过于频繁，请稍后再试。");
    windows.set(p.id, [...recent, time]);
  }
  function reserve(p: Project, kind: "jev" | "asr") {
    if (active >= config.auxConcurrency)
      throw new HttpError(429, "语音和决策服务繁忙，请稍后再试。");
    const usage = id(),
      stamp = now();
    s.transaction(() => {
      const guest = s.get(
        "SELECT id FROM invites WHERE id=? AND kind='guest'",
        p.invite_id,
      );
      const count = s.get<{ n: number }>(
        "SELECT count(*) n FROM aux_usage WHERE project_id=? AND created_at>=?",
        p.id,
        stamp.slice(0, 10),
      )!.n;
      if (count >= (guest ? config.guestAuxDailyLimit : config.auxDailyLimit))
        throw new HttpError(429, "今天的语音和决策额度已用完。");
      s.exec(
        "INSERT INTO aux_usage(id,project_id,kind,status,created_at) VALUES(?,?,?,'reserved',?)",
        usage,
        p.id,
        kind,
        stamp,
      );
    });
    active++;
    return (ok: boolean) => {
      active--;
      s.exec(
        "UPDATE aux_usage SET status=? WHERE id=? AND project_id=?",
        ok ? "settled" : "failed",
        usage,
        p.id,
      );
    };
  }
  function workspace(p: Project, requested?: string) {
    const branchId = requested ?? s.ensureWorkflow(p.id);
    if (
      !s.get(
        "SELECT id FROM workflow_branches WHERE id=? AND project_id=?",
        branchId,
        p.id,
      )
    )
      throw new HttpError(404, "找不到方案。");
    s.ensureAppWorkspace(p.id, branchId);
    const row = s.get<{
      pending_rule_json: string | null;
      last_verification_json: string | null;
    }>(
      "SELECT * FROM app_drafts WHERE branch_id=? AND project_id=?",
      branchId,
      p.id,
    )!;
    const live = s.get<{ app_definition: string }>(
      "SELECT app_definition FROM versions WHERE project_id=? AND id=? AND app_mode='app'",
      p.id,
      p.current_version,
    );
    return {
      branchId,
      definition: runner.draft(p.id, branchId),
      pendingRule: JSON.parse(
        row.pending_rule_json || "null",
      ) as AutomationRule | null,
      lastVerification: JSON.parse(row.last_verification_json || "null"),
      activeAdoptedDefinition: live
        ? (JSON.parse(live.app_definition) as AppDefinition)
        : null,
      baselineRevision: p.baseline_revision,
    };
  }
  function cached(p: Project, scope: string, k?: string) {
    const row =
      k &&
      s.get<{ response_json: string }>(
        "SELECT response_json FROM app_idempotency WHERE project_id=? AND scope=? AND request_key=?",
        p.id,
        scope,
        k,
      );
    return row ? JSON.parse(row.response_json) : undefined;
  }
  function write(
    p: Project,
    scope: string,
    k: string | undefined,
    fn: () => unknown,
  ) {
    return s.transaction(() => {
      const prior = cached(p, scope, k);
      if (prior) return prior;
      const result = fn();
      if (k)
        s.exec(
          "INSERT INTO app_idempotency VALUES(?,?,?,?,?)",
          p.id,
          k,
          scope,
          JSON.stringify(result),
          now(),
        );
      return result;
    });
  }
  function record(p: Project, rid: string) {
    const r = s.get<AppRecord>(
      "SELECT * FROM app_records WHERE id=? AND project_id=?",
      rid,
      p.id,
    );
    if (!r) throw new HttpError(404, "找不到记录。");
    return { ...r, is_sample: !!r.is_sample };
  }
  const tasks = (p: Project) =>
    s
      .all<AppTask>(
        "SELECT * FROM app_tasks WHERE project_id=? ORDER BY rowid",
        p.id,
      )
      .map((t) => ({ ...t, completed: !!t.completed }));
  const actions = (p: Project, branchId: string) =>
    s
      .all<
        Omit<BusinessAction, "created_task_ids"> & { created_task_ids: string }
      >(
        "SELECT * FROM app_action_log WHERE project_id=? AND branch_id=? ORDER BY rowid DESC LIMIT 20",
        p.id,
        branchId,
      )
      .map((a) => ({
        ...a,
        created_task_ids: JSON.parse(a.created_task_ids),
        reverted: !!a.reverted,
        is_draft_trial: !!a.is_draft_trial,
      }));
  app.get("/api/app/state", (req, res) => {
    const p: Project = res.locals.project,
      w = workspace(p, key.optional().parse(req.query.branchId));
    res.json({
      ...w,
      records: s
        .all<AppRecord>(
          "SELECT * FROM app_records WHERE project_id=? ORDER BY rowid",
          p.id,
        )
        .map((r) => ({ ...r, is_sample: !!r.is_sample })),
      tasks: tasks(p),
      recentActions: actions(p, w.branchId),
    });
  });
  app.post("/api/app/records", (req, res) => {
    const p: Project = res.locals.project;
    const d = z
      .object({
        branchId: key.optional(),
        title: key,
        company: key.or(z.literal("")).optional(),
        role: key.or(z.literal("")).optional(),
        notes: z.string().max(4000).optional(),
        status: key,
        isSample: z.boolean().optional(),
        requestKey: common.requestKey,
      })
      .strict()
      .parse(req.body);
    res.status(201).json(
      write(p, "record", d.requestKey, () => {
        const w = workspace(p, d.branchId);
        const def = w.activeAdoptedDefinition || w.definition;
        if (!def.statuses.includes(d.status))
          throw new HttpError(400, "未知状态。");
        const rid = id();
        s.exec(
          "INSERT INTO app_records VALUES(?,?,?,?,?,?,?,?,?,?)",
          rid,
          p.id,
          d.title,
          d.company || "",
          d.role || "",
          d.status,
          d.notes || "",
          Number(!!d.isSample),
          now(),
          now(),
        );
        return { record: record(p, rid) };
      }),
    );
  });
  app.patch("/api/app/records/:id/status", (req, res) => {
    const p: Project = res.locals.project;
    const d = z
      .object({
        ...common,
        status: key,
        viewMode: viewModeSchema.default("kanban"),
        useLiveRules: z.boolean().default(true),
      })
      .strict()
      .parse(req.body);
    res.json(
      write(p, "status:" + req.params.id, d.requestKey, () => {
        const r = record(p, req.params.id),
          w = workspace(p, d.branchId),
          time = now();
        const def = w.activeAdoptedDefinition || w.definition;
        if (!def.statuses.includes(d.status))
          throw new HttpError(400, "未知状态。");
        const createdTasks = evaluateRulesOnStatusChange({
          rules: d.useLiveRules ? def.rules : [],
          record: r,
          oldStatus: r.status,
          newStatus: d.status,
          existingTasks: tasks(p),
          nowIso: time,
          idFactory: id,
          viewMode: d.viewMode,
        });
        s.exec(
          "UPDATE app_records SET status=?,updated_at=? WHERE id=? AND project_id=?",
          d.status,
          time,
          r.id,
          p.id,
        );
        for (const t of createdTasks)
          s.exec(
            "INSERT INTO app_tasks VALUES(?,?,?,?,?,?,0,?,?)",
            t.id,
            p.id,
            r.id,
            t.rule_id,
            t.task_kind,
            t.title,
            time,
            time,
          );
        s.exec(
          "INSERT INTO app_action_log VALUES(?,?,?,?,?,'status',?,?,?,?,0,0,?)",
          id(),
          p.id,
          w.branchId,
          r.id,
          r.title,
          r.status,
          d.status,
          d.viewMode,
          JSON.stringify(createdTasks.map((t) => t.id)),
          time,
        );
        return {
          record: record(p, r.id),
          createdTasks,
          action: actions(p, w.branchId)[0],
        };
      }),
    );
  });
  app.post("/api/app/actions/:id/undo", (req, res) => {
    const p: Project = res.locals.project;
    const d = z
      .object({ requestKey: common.requestKey })
      .strict()
      .parse(req.body || {});
    res.json(
      write(p, "undo:" + req.params.id, d.requestKey, () => {
        const a = s.get<{
          record_id: string;
          old_value: string;
          created_task_ids: string;
          reverted: number;
          rowid: number;
        }>(
          "SELECT rowid,* FROM app_action_log WHERE project_id=? AND id=?",
          p.id,
          req.params.id,
        );
        if (!a) throw new HttpError(404, "找不到操作。");
        if (
          a.reverted ||
          s.get(
            "SELECT id FROM app_action_log WHERE project_id=? AND record_id=? AND rowid>? AND reverted=0",
            p.id,
            a.record_id,
            a.rowid,
          )
        )
          throw new HttpError(409, "只能撤销最近的有效操作。");
        s.exec(
          "UPDATE app_records SET status=?,updated_at=? WHERE project_id=? AND id=?",
          a.old_value,
          now(),
          p.id,
          a.record_id,
        );
        for (const tid of JSON.parse(a.created_task_ids))
          s.exec(
            "DELETE FROM app_tasks WHERE project_id=? AND record_id=? AND id=?",
            p.id,
            a.record_id,
            tid,
          );
        s.exec(
          "UPDATE app_action_log SET reverted=1 WHERE project_id=? AND id=?",
          p.id,
          req.params.id,
        );
        return { ok: true, record: record(p, a.record_id) };
      }),
    );
  });
  app.patch("/api/app/tasks/:id", (req, res) => {
    const p: Project = res.locals.project,
      d = z
        .object({ completed: z.boolean(), requestKey: common.requestKey })
        .strict()
        .parse(req.body);
    res.json(
      write(p, "task:" + req.params.id, d.requestKey, () => {
        if (
          !s.exec(
            "UPDATE app_tasks SET completed=?,updated_at=? WHERE project_id=? AND id=?",
            Number(d.completed),
            now(),
            p.id,
            req.params.id,
          ).changes
        )
          throw new HttpError(404, "找不到任务。");
        return { task: tasks(p).find((t) => t.id === req.params.id) };
      }),
    );
  });
  app.post("/api/jev/research", async (req, res) => {
    const p: Project = res.locals.project;
    const d = z
      .object({
        branchId: key,
        topic: z.enum(Object.keys(topics) as [Topic, ...Topic[]]),
        tags: z.array(z.enum(signals)).max(signals.length),
      })
      .strict()
      .parse(req.body);
    rateLimit(p);
    workspace(p, d.branchId);
    const finish = reserve(p, "jev");
    let ok = false;
    try {
      const result = await discover(d.topic, d.tags, config);
      ok = result.remote;
      res.json(result);
    } finally {
      finish(ok);
    }
  });
  app.post("/api/jev/decide", async (req, res) => {
    const p: Project = res.locals.project,
      d = jevRequestSchema.parse(req.body),
      k = d.utteranceId || d.requestKey;
    rateLimit(p);
    const w = workspace(p, d.branchId),
      selected = d.selectedRecordId ? record(p, d.selectedRecordId) : null;
    if (d.selectedStatus && !w.definition.statuses.includes(d.selectedStatus))
      throw new HttpError(400, "未知状态。");
    const prior = cached(p, "jev_decide", k);
    if (prior) return res.json(prior);
    const lastAction = actions(p, w.branchId).find(
      (a) => !a.reverted && a.old_value !== a.new_value,
    );
    const decision = await decideWithJev(
      d,
      {
        lastAction,
        hasPendingRule: !!w.pendingRule,
        beforeRemote: () => reserve(p, "jev"),
        statuses: w.definition.statuses,
        recordTitle: selected?.title,
        recordStatus: selected?.status,
      },
      config,
    );
    res.json(
      write(p, "jev_decide", k, () => {
        let pendingRule = w.pendingRule;
        if (decision.pendingRule || decision.selectedId === "undo_draft") {
          pendingRule = decision.pendingRule || null;
          s.exec(
            "UPDATE app_drafts SET pending_rule_json=?,updated_at=? WHERE project_id=? AND branch_id=?",
            pendingRule ? JSON.stringify(pendingRule) : null,
            now(),
            p.id,
            w.branchId,
          );
        }
        return {
          decision,
          pendingRule,
          stateHint: {
            branchId: w.branchId,
            undoActionId:
              decision.selectedId === "undo_action"
                ? lastAction?.id
                : undefined,
          },
        };
      }),
    );
  });
  app.post("/api/app/rules/confirm", (req, res) => {
    const p: Project = res.locals.project,
      d = z
        .object({
          ...common,
          rule: automationRuleSchema.optional(),
          toStatus: key.optional(),
          taskKind: key.optional(),
          titleTemplate: z.string().max(300).optional(),
          name: key.optional(),
          generateCandidate: z.boolean().optional(),
        })
        .strict()
        .parse(req.body);
    res.json(
      write(p, "confirm", d.requestKey, () => {
        const w = workspace(p, d.branchId),
          base = d.rule || w.pendingRule;
        if (!base) throw new HttpError(409, "没有待确认的规则。");
        const rule = structuredClone(base);
        rule.effectiveFrom = now();
        if (d.toStatus) {
          rule.trigger.toStatus = d.toStatus;
          if (rule.sourceExample) rule.sourceExample.toStatus = d.toStatus;
        }
        if (d.taskKind)
          rule.action.taskKind = rule.condition.taskKind = d.taskKind;
        if (d.name) rule.name = d.name;
        if (d.titleTemplate !== undefined)
          rule.action.titleTemplate = d.titleTemplate;
        const definition = appDefinitionSchema.parse({
          ...w.definition,
          rules: [...w.definition.rules.filter((r) => r.id !== rule.id), rule],
        });
        const verification = verifyAppDefinition(definition);
        if (!verification.passed) throw new HttpError(400, "规则验证未通过。");
        s.exec(
          "UPDATE app_drafts SET definition_json=?,pending_rule_json=NULL,last_verification_json=?,updated_at=? WHERE project_id=? AND branch_id=?",
          JSON.stringify(definition),
          JSON.stringify(verification),
          now(),
          p.id,
          w.branchId,
        );
        let runId: string | undefined;
        if (d.generateCandidate) {
          const node = id();
          s.exec(
            "INSERT INTO workflow_nodes(id,project_id,branch_id,parent_id,kind,status,created_at) SELECT ?,project_id,id,head_node_id,'app_generation','queued',? FROM workflow_branches WHERE id=? AND project_id=?",
            node,
            now(),
            w.branchId,
            p.id,
          );
          s.exec(
            "UPDATE workflow_branches SET head_node_id=? WHERE id=? AND project_id=?",
            node,
            w.branchId,
            p.id,
          );
          runId = runner.submit(
            p,
            "生成已确认的应用",
            id(),
            w.branchId,
            node,
          ).id;
        }
        return { definition, verification, rule, runId };
      }),
    );
  });
  app.post("/api/app/rules/cancel", (req, res) => {
    const p: Project = res.locals.project,
      d = z
        .object(common)
        .strict()
        .parse(req.body || {});
    res.json(
      write(p, "cancel", d.requestKey, () => {
        const w = workspace(p, d.branchId);
        s.exec(
          "UPDATE app_drafts SET pending_rule_json=NULL,updated_at=? WHERE project_id=? AND branch_id=?",
          now(),
          p.id,
          w.branchId,
        );
        return { ok: true };
      }),
    );
  });
  app.post("/api/app/layout", (req, res) => {
    const p: Project = res.locals.project,
      d = z
        .object({
          ...common,
          expectedBaselineRevision: z.number().int().nonnegative().optional(),
          desktop: viewModeSchema.optional(),
          mobile: viewModeSchema.optional(),
          preserveRules: z.boolean().optional(),
        })
        .strict()
        .refine((x) => x.desktop || x.mobile)
        .parse(req.body);
    res.json(
      write(p, "layout", d.requestKey, () => {
        const w = workspace(p, d.branchId),
          result = runner.commitLayoutVersion(p, w.branchId, d);
        return result;
      }),
    );
  });
  app.post("/api/asr/transcribe", raw, async (req, res) => {
    rateLimit(res.locals.project);
    if (!config.transcribe && (!config.asrBaseUrl || !config.asrApiKey))
      throw new HttpError(
        503,
        "尚未配置语音转写服务，请使用浏览器语音或文字输入。",
      );
    if (!Buffer.isBuffer(req.body) || !req.body.length)
      throw new HttpError(400, "请上传音频。");
    const finish = reserve(res.locals.project, "asr");
    let ok = false;
    try {
      if (config.transcribe) {
        const data = z
          .object({ text: z.string() })
          .parse(await config.transcribe(req.body));
        ok = true;
        return res.json(data);
      }
      const form = new FormData();
      form.append(
        "file",
        new Blob([new Uint8Array(req.body)], { type: req.get("Content-Type") }),
        "speech." +
          ({
            "audio/wav": "wav",
            "audio/mpeg": "mp3",
            "audio/mp4": "m4a",
            "audio/ogg": "ogg",
          }[req.get("Content-Type")!.split(";")[0]] || "webm"),
      );
      form.append("model", config.asrModel);
      const response = await fetch(
        config.asrBaseUrl + "/audio/transcriptions",
        {
          method: "POST",
          headers: { Authorization: "Bearer " + config.asrApiKey },
          body: form,
          signal: AbortSignal.timeout(30000),
        },
      );
      if (response.status === 429) {
        return res
          .status(429)
          .json({ error: "语音转写服务限流，请稍后重试。" });
      }
      if (response.ok) {
        const data = z
          .object({ text: z.string() })
          .parse(await response.json());
        ok = true;
        return res.json(data);
      }
    } catch {
      // Keep upstream details private.
    } finally {
      finish(ok);
    }
    throw new HttpError(502, "语音转写失败，请重试。");
  });
}
