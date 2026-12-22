import { mountAppRoutes } from "./appRoutes.js";
import type express from "express";

import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  hash,
  id,
  now,
  Store,
  type Project,
  type Run,
  type Version,
} from "./store.js";
import type { Config } from "./config.js";
import { HttpError, Runner } from "./runner.js";
import type { ModelCall } from "./model.js";

export function mountApi(
  app: express.Express,
  config: Config,
  store: Store,
  json: express.RequestHandler,
  raw: express.RequestHandler,
  call?: ModelCall,
  background?: (task: Promise<void>) => void,
) {
  store.interrupt();
  const runner = new Runner(store, config, call, background);
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
    });
    next();
  });
  app.use("/api", json);
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const origins = [
        background ? req.get("x-atoms-origin") : config.origin,
        ...(!background && process.env.NODE_ENV !== "production"
          ? ["http://localhost:5173", "http://127.0.0.1:5173"]
          : []),
      ];
      if (!req.headers.origin || !origins.includes(req.headers.origin))
        return res
          .status(403)
          .json({ error: "请求来源无效，请从工作台操作。" });
    }
    next();
  });
  app.get("/api/health", (_req, res) => res.json({ ok: true }));

  const cookieSettings = {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: !!background || config.origin.startsWith("https:"),
    path: "/",
  };
  app.post(["/api/login", "/api/guest"], (req, res) => {
    const guest = /^\/api\/guest\/?$/i.test(req.path);
    const key = (guest ? "guest" : "login") + (req.ip || "unknown");
    const time = Date.now();
    // Durable Objects can be evicted between attempts. Store only a digest of the address.
    const attempts = store.transaction(() => {
      store.exec("DELETE FROM auth_windows WHERE since<?", time - 900000);
      return store.get<{ attempts: number }>(
        "INSERT INTO auth_windows(digest,since,attempts) VALUES(?,?,1) ON CONFLICT(digest) DO UPDATE SET attempts=attempts+1 RETURNING attempts",
        hash(key),
        time,
      )!.attempts;
    });
    if (attempts > (guest ? 10 : 20))
      throw new HttpError(429, "尝试次数过多，请 15 分钟后重试。");
    const trial = guest ? store.createGuest(config.guestDailyLimit) : null;
    let inviteId: string | undefined = trial?.inviteId;
    if (!inviteId) {
      const { code } = z
        .object({ code: z.string().trim().min(1).max(200) })
        .parse(req.body);
      inviteId = store.get<{ id: string }>(
        "SELECT id FROM invites WHERE digest=? AND enabled=1",
        hash(code),
      )?.id;
      if (!inviteId)
        throw new HttpError(401, "邀请码不正确或已停用，请检查后重试。");
    }
    const token = randomBytes(32).toString("base64url");
    store.exec("DELETE FROM sessions WHERE expires_at<?", now());
    store.exec(
      "INSERT INTO sessions VALUES(?,?,?)",
      hash(token),
      inviteId,
      new Date(time + 7 * 86400000).toISOString(),
    );
    res
      .cookie("toy_session", token, {
        ...cookieSettings,
        maxAge: 7 * 86400000,
      })
      .json({ ok: true, projectId: trial?.projectId });
  });
  app.use("/api", (req, res, next) => {
    const token = req.headers.cookie
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith("toy_session="))
      ?.slice("toy_session=".length);
    const session =
      token &&
      store.get<{ invite_id: string }>(
        "SELECT s.invite_id FROM sessions s JOIN invites i ON s.invite_id=i.id WHERE s.digest=? AND s.expires_at>? AND i.enabled=1",
        hash(token),
        now(),
      );
    if (!session) return res.status(401).json({ error: "请先输入邀请码。" });
    res.locals.project = store.get<Project>(
      "SELECT * FROM projects WHERE invite_id=?",
      session.invite_id,
    )!;
    res.locals.sessionDigest = hash(token!);
    next();
  });
  mountAppRoutes(app, runner, raw);
  app.post("/api/logout", (_req, res) => {
    store.exec("DELETE FROM sessions WHERE digest=?", res.locals.sessionDigest);
    res.clearCookie("toy_session", cookieSettings).json({ ok: true });
  });
  app.get("/api/project", (_req, res) => {
    const project = res.locals.project as Project;
    const dailyUsed = store.get<{ n: number }>(
      "SELECT count(*) n FROM runs WHERE project_id=? AND created_at>=?",
      project.id,
      now().slice(0, 10),
    )!.n;
    res.json({
      project: {
        ...project,
        isGuest: !!store.get(
          "SELECT id FROM invites WHERE id=? AND kind='guest'",
          project.invite_id,
        ),
      },
      messages: store.all(
        "SELECT * FROM messages WHERE project_id=? ORDER BY rowid",
        project.id,
      ),
      versions: store.all(
        "SELECT id,number,summary,created_at,adopted_at,restored_from,app_mode,title,branch_id FROM versions WHERE project_id=? ORDER BY number DESC",
        project.id,
      ),
      run:
        store.get<Run>(
          "SELECT * FROM runs WHERE project_id=? ORDER BY rowid DESC LIMIT 1",
          project.id,
        ) || null,
      service: {
        ready: !runner.readiness(),
        reason: runner.readiness(),
        model: config.model,
        dailyLimit: runner.effectiveDailyLimit(project.id),
        jevConfigured: !!(
          config.jevBaseUrl &&
          config.jevApiKey &&
          config.jevModel
        ),
        asrConfigured:
          !!config.transcribe || !!(config.asrBaseUrl && config.asrApiKey),
        dailyRemaining: Math.max(
          0,
          runner.effectiveDailyLimit(project.id) - dailyUsed,
        ),
      },
    });
  });
  app.get("/api/workflow/tree", (_req, res) => {
    const project = res.locals.project as Project;
    store.ensureWorkflow(project.id);
    res.json({
      baselineRevision: project.baseline_revision || 0,
      branches: store.all(
        "SELECT * FROM workflow_branches WHERE project_id=? ORDER BY created_at",
        project.id,
      ),
      nodes: store.all(
        "SELECT * FROM workflow_nodes WHERE project_id=? ORDER BY created_at",
        project.id,
      ),
    });
  });
  app.get("/api/workflow/branches/:id/messages", (req, res) => {
    const project = res.locals.project as Project;
    const branch = store.get<{ id: string }>(
      "SELECT id FROM workflow_branches WHERE id=? AND project_id=?",
      req.params.id,
      project.id,
    );
    if (!branch) throw new HttpError(404, "找不到这个方案。");
    res.json({
      messages: store.all(
        "SELECT * FROM workflow_messages WHERE branch_id=? AND project_id=? ORDER BY created_at,rowid",
        branch.id,
        project.id,
      ),
    });
  });
  app.post("/api/workflow/branches", (req, res) => {
    const project = res.locals.project as Project;
    const data = z
      .object({
        sourceNodeId: z.string().optional(),
        name: z.string().trim().min(1).max(60),
      })
      .parse(req.body);
    store.ensureWorkflow(project.id);
    const source = data.sourceNodeId
      ? store.get<{ id: string; branch_id: string; version_id: string | null }>(
          "SELECT id,branch_id,version_id FROM workflow_nodes WHERE id=? AND project_id=?",
          data.sourceNodeId,
          project.id,
        )
      : undefined;
    if (data.sourceNodeId && !source)
      throw new HttpError(404, "找不到这个步骤。");
    const inherited = source
      ? store.get<{ version_id: string | null }>(
          "WITH RECURSIVE ancestry(id,parent_id,version_id,depth) AS (SELECT id,parent_id,version_id,0 FROM workflow_nodes WHERE id=? AND project_id=? UNION ALL SELECT n.id,n.parent_id,n.version_id,a.depth+1 FROM workflow_nodes n JOIN ancestry a ON n.id=a.parent_id WHERE n.project_id=?) SELECT version_id FROM ancestry WHERE version_id IS NOT NULL ORDER BY depth LIMIT 1",
          source.id,
          project.id,
          project.id,
        )
      : undefined;
    const branchId = id();
    const nodeId = id();
    store.transaction(() => {
      store.exec(
        "INSERT INTO workflow_branches(id,project_id,name,source_node_id,candidate_version_id,created_at) VALUES(?,?,?,?,?,?)",
        branchId,
        project.id,
        data.name,
        source?.id || null,
        inherited?.version_id || null,
        now(),
      );
      store.exec(
        "INSERT INTO workflow_nodes(id,project_id,branch_id,parent_id,kind,status,created_at) VALUES(?,?,?,?, 'fork','ready',?)",
        nodeId,
        project.id,
        branchId,
        source?.id || null,
        now(),
      );
      store.exec(
        "UPDATE workflow_branches SET head_node_id=? WHERE id=? AND project_id=?",
        nodeId,
        branchId,
        project.id,
      );
    });
    res.status(201).json({ branchId, nodeId });
  });
  app.post("/api/workflow/nodes/:id/messages", (req, res) => {
    const project = res.locals.project as Project;
    const data = z
      .object({ content: z.string().trim().min(1).max(4000) })
      .parse(req.body);
    const node = store.get<{ id: string; branch_id: string }>(
      "SELECT id,branch_id FROM workflow_nodes WHERE id=? AND project_id=?",
      req.params.id,
      project.id,
    );
    if (!node) throw new HttpError(404, "找不到这个步骤。");
    const messageId = id();
    store.exec(
      "INSERT INTO workflow_messages(id,project_id,branch_id,node_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)",
      messageId,
      project.id,
      node.branch_id,
      node.id,
      "user",
      data.content,
      now(),
    );
    res.status(201).json({ id: messageId });
  });
  app.post("/api/workflow/nodes/:id/replies", (req, res) => {
    const project = res.locals.project as Project;
    const data = z
      .object({
        content: z.string().trim().min(1).max(4000),
        requestKey: z.string().uuid(),
      })
      .parse(req.body);
    const source = store.get<{ id: string; branch_id: string }>(
      "SELECT id,branch_id FROM workflow_nodes WHERE id=? AND project_id=?",
      req.params.id,
      project.id,
    );
    if (!source) throw new HttpError(404, "找不到这个步骤。");
    const duplicate = store.get<Run>(
      "SELECT * FROM runs WHERE project_id=? AND request_key=?",
      project.id,
      data.requestKey,
    );
    if (duplicate) {
      if (
        duplicate.prompt !== data.content ||
        duplicate.workflow_branch_id !== source.branch_id
      )
        throw new HttpError(409, "请求编号已用于其他操作，请刷新后重试。");
      res
        .status(202)
        .json({ runId: duplicate.id, nodeId: duplicate.workflow_node_id });
      return;
    }
    const nodeId = id();
    store.transaction(() => {
      store.exec(
        "INSERT INTO workflow_nodes(id,project_id,branch_id,parent_id,kind,status,prompt,created_at) VALUES(?,?,?,?,'discussion','queued',?,?)",
        nodeId,
        project.id,
        source.branch_id,
        source.id,
        data.content,
        now(),
      );
    });
    try {
      const run = runner.submit(
        project,
        data.content,
        data.requestKey,
        source.branch_id,
        nodeId,
      );
      res.status(202).json({ runId: run.id, nodeId });
    } catch (error) {
      store.exec(
        "UPDATE workflow_nodes SET status='failed' WHERE id=? AND project_id=?",
        nodeId,
        project.id,
      );
      throw error;
    }
  });
  app.post(
    ["/api/workflow/branches/:id/advance", "/api/app/branches/:id/generate"],
    (req, res) => {
      const appMode = /\/generate\/?$/i.test(req.path);
      const project = res.locals.project as Project;
      const data = z
        .object({
          prompt: z.string().trim().min(1).max(6000),
          requestKey: appMode ? z.string().min(1).max(200) : z.string().uuid(),
        })
        .parse(
          appMode ? { prompt: "生成已确认的应用", ...req.body } : req.body,
        );
      const branch = store.get<{ id: string; head_node_id: string | null }>(
        "SELECT id,head_node_id FROM workflow_branches WHERE id=? AND project_id=?",
        String(req.params.id),
        project.id,
      );
      if (!branch) throw new HttpError(404, "找不到这个方案。");
      const duplicate = store.get<Run>(
        "SELECT * FROM runs WHERE project_id=? AND request_key=?",
        project.id,
        data.requestKey,
      );
      if (duplicate) {
        if (
          duplicate.prompt !== data.prompt ||
          duplicate.workflow_branch_id !== branch.id ||
          appMode !==
            !!store.get(
              "SELECT id FROM workflow_nodes WHERE id=? AND project_id=? AND kind='app_generation'",
              duplicate.workflow_node_id || null,
              project.id,
            )
        )
          throw new HttpError(409, "请求编号已用于其他操作，请刷新后重试。");
        res
          .status(202)
          .json({ runId: duplicate.id, nodeId: duplicate.workflow_node_id });
        return;
      }
      const nodeId = id();
      store.transaction(() => {
        store.exec(
          "INSERT INTO workflow_nodes(id,project_id,branch_id,parent_id,kind,status,prompt,created_at) VALUES(?,?,?,?,?,'queued',?,?)",
          nodeId,
          project.id,
          branch.id,
          branch.head_node_id,
          appMode ? "app_generation" : "generation",
          data.prompt,
          now(),
        );
        store.exec(
          "UPDATE workflow_branches SET head_node_id=? WHERE id=? AND project_id=?",
          nodeId,
          branch.id,
          project.id,
        );
      });
      try {
        if (appMode) store.ensureAppWorkspace(project.id, branch.id);
        const run = runner.submit(
          project,
          data.prompt,
          data.requestKey,
          branch.id,
          nodeId,
        );
        res.status(202).json({ runId: run.id, nodeId });
      } catch (error) {
        store.exec(
          "UPDATE workflow_nodes SET status='failed' WHERE id=? AND project_id=?",
          nodeId,
          project.id,
        );
        throw error;
      }
    },
  );
  app.post("/api/workflow/versions/:id/adopt", (req, res) => {
    const project = res.locals.project as Project;
    const data = z
      .object({ expectedBaselineRevision: z.number().int().nonnegative() })
      .parse(req.body);
    const version = store.get<Version>(
      "SELECT * FROM versions WHERE id=? AND project_id=? AND branch_id IS NOT NULL",
      req.params.id,
      project.id,
    );
    if (!version) throw new HttpError(404, "找不到这个候选版本。");
    store.transaction(() => {
      const fresh = store.get<Project>(
        "SELECT * FROM projects WHERE id=?",
        project.id,
      )!;
      if ((fresh.baseline_revision || 0) !== data.expectedBaselineRevision)
        throw new HttpError(409, "当前作品已变化，请刷新后再采用。");
      if (
        store.get(
          `SELECT id FROM runs WHERE project_id=? AND status IN ${"('accepted','generating','checking','repairing','stopping')"}`,
          project.id,
        )
      )
        throw new HttpError(409, "请等待当前生成结束后再采用。");
      store.exec(
        "UPDATE versions SET adopted_at=? WHERE id=? AND project_id=?",
        now(),
        version.id,
        project.id,
      );
      store.exec(
        "UPDATE projects SET title=?,current_version=?,requirements=?,baseline_revision=baseline_revision+1 WHERE id=?",
        version.title,
        version.id,
        version.requirements,
        project.id,
      );
    });
    res.json({ ok: true });
  });
  const versionFor = (versionId: string, project: Project) => {
    const version = store.get<Version>(
      "SELECT * FROM versions WHERE id=? AND project_id=?",
      versionId,
      project.id,
    );
    if (!version) throw new HttpError(404, "找不到这个版本。");
    return version;
  };
  const runFor = (runId: string, project: Project) => {
    const run = store.get<Run>(
      "SELECT * FROM runs WHERE id=? AND project_id=?",
      runId,
      project.id,
    );
    if (!run) throw new HttpError(404, "找不到这个任务。");
    return run;
  };
  app.get("/api/versions/:id", (req, res) =>
    res.json(versionFor(req.params.id, res.locals.project)),
  );
  app.get("/api/versions/:id/download", (req, res) => {
    const version = versionFor(req.params.id, res.locals.project);
    res
      .set({
        "Content-Disposition": `attachment; filename="toy-v${version.number}.html"`,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:",
      })
      .send(version.html);
  });
  app.post("/api/versions/:id/restore", (req, res) =>
    res.json({
      ...runner.restore(
        res.locals.project,
        versionFor(req.params.id, res.locals.project),
      ),
    }),
  );
  app.post("/api/runs", (req, res) => {
    const data = z
      .object({
        prompt: z.string().trim().min(1).max(6000),
        requestKey: z.string().uuid(),
      })
      .parse(req.body);
    res
      .status(202)
      .json(runner.submit(res.locals.project, data.prompt, data.requestKey));
  });
  app.get("/api/runs/:id", (req, res) =>
    res.json(runFor(req.params.id, res.locals.project)),
  );
  app.post("/api/runs/:id/stop", (req, res) => {
    runner.stop(runFor(req.params.id, res.locals.project));
    res.json({ ok: true });
  });
  app.get("/api/runs/:id/events", (req, res) => {
    const run = runFor(req.params.id, res.locals.project);
    res.set({
      "Content-Type": "text/event-stream",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    let last = Number(req.headers["last-event-id"] || 0);
    if (!Number.isSafeInteger(last) || last < 0) last = 0;
    let closed = false;
    const timer = setInterval(() => pump(), 500);
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      res.end();
    };
    const pump = () => {
      if (closed) return;
      const valid = store.get(
        "SELECT s.digest FROM sessions s JOIN invites i ON i.id=s.invite_id WHERE s.digest=? AND s.expires_at>? AND i.enabled=1",
        res.locals.sessionDigest,
        now(),
      );
      if (!valid) return close();
      for (const event of store.all<{
        seq: number;
        status: string;
        detail: string;
      }>(
        "SELECT seq,status,detail FROM run_events WHERE run_id=? AND seq>? ORDER BY seq",
        run.id,
        last,
      )) {
        res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
        last = event.seq;
      }
      if (!runner.live(run.id, run.project_id)) {
        res.write("event: done\ndata: {}\n\n");
        close();
      } else res.write(": heartbeat\n\n");
    };
    pump();
    req.on("close", close);
  });
  app.use("/api", (_req, _res) => {
    throw new HttpError(404, "接口不存在。");
  });
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (res.headersSent) return res.end();
      if (
        error instanceof Error &&
        "status" in error &&
        Number(error.status) === 413
      )
        return res
          .status(413)
          .json({ error: "上传内容过大，请缩短录音或减小输入体积。" });
      if (error instanceof HttpError)
        return res.status(error.status).json({ error: error.message });
      if (
        error instanceof z.ZodError ||
        (error instanceof Error &&
          "status" in error &&
          Number(error.status) === 400)
      )
        return res
          .status(400)
          .json({ error: "输入格式不正确或内容过长，请检查后重试。" });
      // Log a class name only: raw database/model exceptions may carry private content.
      console.error(
        "Request failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      res.status(500).json({ error: "服务暂时不可用，请稍后重试。" });
    },
  );
  return runner;
}
