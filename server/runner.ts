import { grid, gridPrompt, gridOptions } from "./grid.js";
import { appCodegenSystemPrompt } from "./model.js";
import {
  appDefinitionSchema,
  createDefaultSampleRecords,
  renderAppBundleHtml,
  verifyAppDefinition,
  verifyGeneratedAppHtml,
  type AppDefinition,
  type ViewMode,
} from "../shared/appModel.js";
function compile(d: AppDefinition) {
  const report = verifyAppDefinition(d);
  if (!report.passed) throw Error("规则回放失败");
  const html = prepareHtml(
    renderAppBundleHtml(d, createDefaultSampleRecords()),
  );
  const result = verifyGeneratedAppHtml(html, d);
  if (!result.ok) throw Error(result.reason);
  return { html, report };
}
import {
  activeStates,
  id,
  now,
  Store,
  type Project,
  type Run,
  type Version,
} from "./store.js";
import type { Config } from "./config.js";
import {
  modelCall,
  responseSchema,
  systemPrompt,
  type ModelCall,
} from "./model.js";
import { prepareHtml, sourceHtml } from "./html.js";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export class Runner {
  controllers = new Map<string, AbortController>();
  constructor(
    public store: Store,
    public config: Config,
    private call: ModelCall = modelCall(config),
    private background?: (task: Promise<void>) => void,
  ) {}
  effectiveDailyLimit(projectId: string) {
    return (
      this.store.get<{ daily_limit: number | null }>(
        "SELECT i.daily_limit FROM invites i JOIN projects p ON p.invite_id=i.id WHERE p.id=?",
        projectId,
      )?.daily_limit ?? this.config.dailyLimit
    );
  }
  draft(projectId: string, branchId: string): AppDefinition {
    const row = this.store.get<{ definition_json: string }>(
      "SELECT definition_json FROM app_drafts WHERE branch_id=? AND project_id=?",
      branchId,
      projectId,
    );
    if (!row) throw new HttpError(404, "找不到应用草稿。");
    return appDefinitionSchema.parse(JSON.parse(row.definition_json));
  }
  readiness() {
    if (!this.config.enabled) return "生成服务已暂停，请稍后再试。";
    if (!this.config.apiKey) return "尚未配置模型密钥，请联系管理员完成连接。";
    if (!this.config.monthlyBudget)
      return "尚未设置模型用量预算，请联系管理员。";
    return null;
  }
  submit(
    project: Project,
    prompt: string,
    requestKey: string,
    workflowBranchId?: string,
    workflowNodeId?: string,
  ) {
    const s = this.store;
    const run = s.transaction(() => {
      const duplicate = s.get<Run>(
        "SELECT * FROM runs WHERE project_id=? AND request_key=?",
        project.id,
        requestKey,
      );
      if (duplicate) return duplicate;
      const reason = this.readiness();
      if (reason) throw new HttpError(503, reason);
      if (
        s.get(
          `SELECT id FROM runs WHERE project_id=? AND status IN ${activeStates}`,
          project.id,
        )
      )
        throw new HttpError(409, "当前任务还在进行，请完成或停止后再提交。");
      const count = s.get<{ n: number }>(
        `SELECT count(*) n FROM runs WHERE status IN ${activeStates}`,
      )!.n;
      if (count >= this.config.concurrency)
        throw new HttpError(429, "当前工作席位已满，请稍后重试。");
      const used = s.get<{ n: number }>(
        "SELECT count(*) n FROM runs WHERE project_id=? AND created_at>=?",
        project.id,
        now().slice(0, 10),
      )!.n;
      if (used >= this.effectiveDailyLimit(project.id))
        throw new HttpError(429, "今天的生成次数已用完，请明天再来。");
      if (this.budgetUsed() >= this.config.monthlyBudget)
        throw new HttpError(429, "本月模型额度已用完，请联系管理员。");
      const runId = id();
      const current = s.get<Project>(
        "SELECT * FROM projects WHERE id=?",
        project.id,
      )!;
      s.exec(
        "INSERT INTO runs(id,project_id,base_version,status,prompt,request_key,error,created_at,updated_at,workflow_branch_id,workflow_node_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        runId,
        project.id,
        workflowBranchId
          ? s.get<{ candidate_version_id: string | null }>(
              "SELECT candidate_version_id FROM workflow_branches WHERE id=? AND project_id=?",
              workflowBranchId,
              project.id,
            )?.candidate_version_id || null
          : current.current_version,
        "accepted",
        prompt,
        requestKey,
        null,
        now(),
        now(),
        workflowBranchId || null,
        workflowNodeId || null,
      );
      if (workflowBranchId && workflowNodeId) {
        s.exec(
          "INSERT INTO workflow_messages(id,project_id,branch_id,node_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)",
          id(),
          project.id,
          workflowBranchId,
          workflowNodeId,
          "user",
          prompt,
          now(),
        );
        s.exec(
          "UPDATE workflow_nodes SET status='running',prompt=?,run_id=? WHERE id=? AND project_id=?",
          prompt,
          runId,
          workflowNodeId,
          project.id,
        );
      } else s.message(project.id, "user", prompt, runId);
      s.event(runId, "accepted", "需求已收到，准备构建。");
      return s.get<Run>(
        "SELECT * FROM runs WHERE id=? AND project_id=?",
        runId,
        project.id,
      )!;
    });
    if (run.status === "accepted" && !this.controllers.has(run.id)) {
      const controller = new AbortController();
      this.controllers.set(run.id, controller);
      if (this.background) this.background(this.execute(run, controller));
      else
        setImmediate(() => {
          void this.execute(run, controller);
        });
    }
    return run;
  }
  budgetUsed() {
    return this.store.get<{ n: number }>(
      "SELECT COALESCE(sum(CASE WHEN actual IS NULL THEN reserved ELSE actual END),0) n FROM usage WHERE created_at>=?",
      now().slice(0, 7),
    )!.n;
  }
  live(runId: string, projectId: string) {
    return !!this.store.get(
      `SELECT id FROM runs WHERE id=? AND project_id=? AND status IN ${activeStates}`,
      runId,
      projectId,
    );
  }
  stop(run: Run) {
    if (!this.live(run.id, run.project_id)) return;
    this.store.transaction(() => {
      this.store.event(run.id, "cancelled", "任务已停止，已有版本已保留。");
      if (run.workflow_branch_id && run.workflow_node_id) {
        this.store.exec(
          "INSERT INTO workflow_messages(id,project_id,branch_id,node_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)",
          id(),
          run.project_id,
          run.workflow_branch_id,
          run.workflow_node_id,
          "assistant",
          "已停止本次生成，已有版本保持不变。",
          now(),
        );
        this.store.exec(
          "UPDATE workflow_nodes SET status='cancelled' WHERE id=? AND project_id=?",
          run.workflow_node_id,
          run.project_id,
        );
      } else
        this.store.message(
          run.project_id,
          "assistant",
          "已停止本次构建，已有版本保持不变。",
          run.id,
        );
    });
    this.controllers.get(run.id)?.abort();
  }
  async execute(run: Run, controller: AbortController) {
    const s = this.store;
    let usageId: string | null = null;
    const timer = setTimeout(
      () => controller.abort(new Error("timeout")),
      this.config.timeout,
    );
    try {
      if (!this.live(run.id, run.project_id)) return;
      const project = s.get<Project>(
        "SELECT * FROM projects WHERE id=?",
        run.project_id,
      )!;
      const branchId = s.get<{ workflow_branch_id: string | null }>(
        "SELECT workflow_branch_id FROM runs WHERE id=? AND project_id=?",
        run.id,
        run.project_id,
      )?.workflow_branch_id;
      const workflowNode = run.workflow_node_id
        ? s.get<{ kind: string; parent_id: string | null }>(
            "SELECT kind,parent_id FROM workflow_nodes WHERE id=? AND project_id=?",
            run.workflow_node_id,
            project.id,
          )
        : undefined;
      const branch = branchId
        ? s.get<{
            candidate_version_id: string | null;
            head_node_id: string | null;
            clarified: number;
          }>(
            "SELECT candidate_version_id,head_node_id,clarified FROM workflow_branches WHERE id=? AND project_id=?",
            branchId,
            project.id,
          )
        : undefined;
      const baseVersionId = branchId
        ? branch?.candidate_version_id || null
        : run.base_version;
      const version = baseVersionId
        ? s.get<Version>(
            "SELECT * FROM versions WHERE id=? AND project_id=?",
            baseVersionId,
            project.id,
          )
        : undefined;
      const alreadyClarified = branchId
        ? !!branch?.clarified
        : !!project.clarified;
      const draftDefinition =
        workflowNode?.kind === "app_generation" && branchId
          ? this.draft(project.id, branchId)
          : undefined;
      const fresh =
        !draftDefinition &&
        workflowNode?.kind !== "discussion" &&
        run.prompt.startsWith("【新建已确认】\n");
      const gridConfig = fresh ? gridOptions(run.prompt) : undefined;
      const context = JSON.stringify(
        fresh
          ? {
              request: run.prompt,
              workflowMode: "generate",
              alreadyClarified: true,
            }
          : {
              request: run.prompt,
              draftDefinition,
              rules: draftDefinition?.rules,
              appDefinition: version?.app_definition
                ? JSON.parse(version.app_definition)
                : null,
              workflowMode: draftDefinition
                ? "app_codegen"
                : workflowNode?.kind === "discussion"
                  ? "discussion"
                  : "generate",
              alreadyClarified,
              requirements: version?.requirements || project.requirements,
              currentHtml: version ? sourceHtml(version.html) : "",
              recentConversation: branchId
                ? s
                    .all(
                      "SELECT role,content FROM workflow_messages WHERE branch_id=? AND project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 8",
                      branchId,
                      project.id,
                    )
                    .reverse()
                : s
                    .all(
                      "SELECT role,content FROM messages WHERE project_id=? ORDER BY rowid DESC LIMIT 6",
                      project.id,
                    )
                    .reverse(),
            },
      );
      const messages = [
        {
          role: "system",
          content: gridConfig
            ? gridPrompt
            : draftDefinition
              ? appCodegenSystemPrompt
              : systemPrompt,
        },
        { role: "user", content: context },
      ];
      s.event(run.id, "generating", "正在理解需求并生成网页。");
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!this.live(run.id, run.project_id)) return;
        if (controller.signal.aborted) throw new Error("timeout");
        const bytes = Buffer.byteLength(JSON.stringify(messages));
        if (bytes > this.config.contextBytes)
          throw new Error(
            "页面或对话已超出单次处理上限，请联系管理员调整上限或缩小需求。",
          );
        // UTF-8 bytes plus conservative framing overhead bound input tokens for this text-only adapter.
        const reserve =
          bytes + messages.length * 128 + this.config.outputTokens;
        usageId = id();
        s.transaction(() => {
          if (this.budgetUsed() + reserve > this.config.monthlyBudget)
            throw new Error("剩余额度不足以安全启动本次调用，请联系管理员。");
          s.exec(
            "INSERT INTO usage VALUES(?,?,?,?,?,?,?)",
            usageId!,
            run.id,
            this.config.model,
            reserve,
            null,
            "reserved",
            now(),
          );
        });
        const result = await this.call(messages, controller.signal);
        if (result.usage !== undefined)
          s.exec(
            "UPDATE usage SET actual=?,status='settled' WHERE id=?",
            result.usage,
            usageId,
          );
        else
          s.exec("UPDATE usage SET status='unconfirmed' WHERE id=?", usageId);
        usageId = null;
        if (!this.live(run.id, run.project_id)) return;
        if (controller.signal.aborted) throw new Error("timeout");
        s.event(run.id, "checking", "正在检查网页格式和允许的内容。");
        let saving = false;
        try {
          if (result.truncated)
            throw new Error("输出被截断，请缩短网页并返回完整结果。");
          const raw = result.content
            .trim()
            .replace(/^```(?:json)?\s*|\s*```$/gi, "");
          const data = gridConfig
            ? grid(raw, run.prompt, gridConfig)
            : responseSchema.parse(JSON.parse(raw));
          if (
            draftDefinition &&
            !["deliver_app", "clarify"].includes(data.kind)
          )
            throw Error("返回类型与生成模式不符");
          if (!draftDefinition && data.kind === "deliver_app")
            throw Error("返回类型与生成模式不符");
          if (data.kind === "discussion") {
            if (
              !branchId ||
              !run.workflow_node_id ||
              workflowNode?.kind !== "discussion"
            )
              throw new Error("讨论回复类型与当前步骤不匹配。");
            saving = true;
            s.transaction(() => {
              s.exec(
                "UPDATE workflow_nodes SET status='completed' WHERE id=? AND project_id=?",
                run.workflow_node_id!,
                project.id,
              );
              s.exec(
                "UPDATE workflow_branches SET head_node_id=? WHERE id=? AND project_id=?",
                run.workflow_node_id!,
                branchId,
                project.id,
              );
              s.exec(
                "INSERT INTO workflow_messages(id,project_id,branch_id,node_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)",
                id(),
                project.id,
                branchId,
                run.workflow_node_id!,
                "assistant",
                data.reply,
                now(),
              );
              s.event(run.id, "completed", "节点讨论已回复。");
            });
            return;
          }
          if (data.kind === "clarify") {
            if (alreadyClarified)
              throw new Error(
                "已进行过澄清，请使用待补充信息生成网页，不要继续提问。",
              );
            saving = true;
            s.transaction(() => {
              if (branchId && run.workflow_node_id) {
                s.exec(
                  "UPDATE workflow_branches SET clarified=1 WHERE id=? AND project_id=?",
                  branchId,
                  project.id,
                );
                s.exec(
                  "UPDATE workflow_nodes SET status='waiting_input' WHERE id=? AND project_id=?",
                  run.workflow_node_id,
                  project.id,
                );
                s.exec(
                  "INSERT INTO workflow_messages(id,project_id,branch_id,node_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)",
                  id(),
                  project.id,
                  branchId,
                  run.workflow_node_id,
                  "assistant",
                  data.question,
                  now(),
                );
              } else {
                s.exec(
                  "UPDATE projects SET clarified=1 WHERE id=?",
                  project.id,
                );
                s.message(project.id, "assistant", data.question, run.id);
              }
              s.event(
                run.id,
                "awaiting_input",
                "需要补充一点信息，再继续构建。",
              );
            });
            return;
          }
          const definition =
            data.kind === "deliver_app" ? data.appDefinition : undefined;
          if (definition && draftDefinition) {
            for (const key of [
              "rules",
              "statuses",
              "views",
              "availableViews",
            ] as const)
              if (
                JSON.stringify(definition[key]) !==
                JSON.stringify(draftDefinition[key])
              )
                throw Error("必须完整保留已确认规则、状态与视图");
            if (
              JSON.stringify(this.draft(project.id, branchId!)) !==
              JSON.stringify(draftDefinition)
            )
              throw Error("草稿已变化");
          }
          const bundle = definition ? compile(definition) : null;
          const html =
            data.kind === "deliver" ? prepareHtml(data.html) : bundle!.html;
          saving = true;
          s.transaction(() => {
            const fresh = s.get<Project>(
              "SELECT * FROM projects WHERE id=?",
              project.id,
            )!;
            if (
              !this.live(run.id, run.project_id) ||
              (!branchId && fresh.current_version !== run.base_version)
            )
              throw new Error("项目版本已变化，本次结果没有覆盖当前版本。");
            const versionId = id();
            const number = s.get<{ n: number }>(
              "SELECT COALESCE(max(number),0)+1 n FROM versions WHERE project_id=?",
              project.id,
            )!.n;
            s.exec(
              "INSERT INTO versions(id,project_id,number,parent_id,restored_from,html,requirements,summary,assumptions,created_at,title,branch_id,source_node_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
              versionId,
              project.id,
              number,
              run.base_version,
              null,
              html,
              fresh ? run.prompt : data.requirements,
              data.summary,
              JSON.stringify(data.assumptions),
              now(),
              data.title,
              branchId || null,
              run.workflow_node_id || null,
            );
            if (branchId && run.workflow_node_id) {
              if (definition && bundle) {
                const json = JSON.stringify(definition),
                  report = JSON.stringify(bundle.report);
                s.exec(
                  "UPDATE versions SET app_mode='app',app_definition=?,verification_report=? WHERE id=? AND project_id=?",
                  json,
                  report,
                  versionId,
                  project.id,
                );
                s.exec(
                  "UPDATE app_drafts SET definition_json=?,last_verification_json=?,updated_at=? WHERE branch_id=? AND project_id=?",
                  json,
                  report,
                  now(),
                  branchId,
                  project.id,
                );
              }
              s.exec(
                "UPDATE workflow_nodes SET kind=?,status='completed',version_id=? WHERE id=? AND project_id=?",
                definition ? "app_generation" : "generation",
                versionId,
                run.workflow_node_id,
                project.id,
              );
              s.exec(
                "UPDATE workflow_branches SET clarified=0,candidate_version_id=?,head_node_id=? WHERE id=? AND project_id=?",
                versionId,
                run.workflow_node_id,
                branchId,
                project.id,
              );
              // Branch outputs keep their requirements on the immutable version; they do not rewrite the project baseline.
              s.exec(
                "INSERT INTO workflow_messages(id,project_id,branch_id,node_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)",
                id(),
                project.id,
                branchId,
                run.workflow_node_id,
                "assistant",
                `${data.summary}\n\n网页已生成并完成格式与内容限制检查；请预览确认后采用。${data.assumptions.length ? "\n\n采用的默认值：\n" + data.assumptions.join("\n") : ""}`,
                now(),
              );
            } else {
              s.exec(
                "UPDATE projects SET title=?,current_version=?,requirements=?,clarified=0 WHERE id=?",
                data.title,
                versionId,
                fresh ? run.prompt : data.requirements,
                project.id,
              );
              s.message(
                project.id,
                "assistant",
                `${data.summary}\n\n网页已生成，已检查格式与内容限制；请在预览中确认效果。${data.assumptions.length ? "\n\n采用的默认值：\n" + data.assumptions.join("\n") : ""}`,
                run.id,
                versionId,
              );
            }
            s.event(run.id, "completed", "网页已保存，可以预览和继续修改。");
          });
          return;
        } catch (error) {
          if (saving)
            throw new Error(
              "保存结果失败，已有版本已保留。请刷新后检查版本记录。",
            );
          if (error instanceof Error && error.message === "草稿已变化")
            throw error;
          const detail =
            error instanceof SyntaxError
              ? "模型返回的结构化内容无法解析"
              : error instanceof Error && "issues" in error
                ? "模型返回的字段缺失或类型错误"
                : error instanceof Error && error.message.startsWith("不支持 ")
                  ? "页面含禁用属性，请用 addEventListener 绑定事件并移除外部资源"
                  : error instanceof Error &&
                      /^(输出被截断|需要包含 doctype|首版不支持 |首版链接|请使用内置图形|页面超过大小限制|返回类型与生成模式不符|必须完整保留|讨论回复类型)/.test(
                        error.message,
                      )
                    ? error.message.slice(0, 120).replace(/。$/, "")
                    : "生成内容未通过校验";
          if (attempt === 1)
            throw new Error(
              (attempt ? "自动修复后仍未通过检查。" : "") +
                detail +
                "。已有版本已保留，请调整需求后重试。",
            );
          s.event(
            run.id,
            "repairing",
            "结果未通过检查，正在进行唯一的一次自动修复。",
          );
          // Avoid resending invalid oversized output: ask for a fresh, smaller response using the original context.
          messages.push({
            role: "user",
            content: `上次输出未通过检查：${detail}。重新生成符合要求的完整 JSON；减小页面体积。`,
          });
        }
      }
    } catch (error) {
      if (usageId)
        s.exec("UPDATE usage SET status='unconfirmed' WHERE id=?", usageId);
      if (this.live(run.id, run.project_id)) {
        const safe = controller.signal.aborted
          ? "本次生成超时，已有版本已保留，请稍后重试。"
          : error instanceof Error
            ? error.message
            : "生成失败，请稍后重试。";
        const message =
          safe.includes("fetch") || safe.includes("JSON")
            ? "模型连接或响应异常，已有版本已保留。"
            : safe;
        s.transaction(() => {
          s.exec(
            "UPDATE runs SET error=? WHERE id=? AND project_id=?",
            message,
            run.id,
            run.project_id,
          );
          if (run.workflow_node_id)
            s.exec(
              "UPDATE workflow_nodes SET status='failed' WHERE id=? AND project_id=?",
              run.workflow_node_id,
              run.project_id,
            );
          s.event(run.id, "failed", message);
          if (run.workflow_branch_id && run.workflow_node_id)
            s.exec(
              "INSERT INTO workflow_messages(id,project_id,branch_id,node_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)",
              id(),
              run.project_id,
              run.workflow_branch_id,
              run.workflow_node_id,
              "assistant",
              message,
              now(),
            );
          else s.message(run.project_id, "assistant", message, run.id);
        });
      }
    } finally {
      clearTimeout(timer);
      this.controllers.delete(run.id);
    }
  }
  commitLayoutVersion(
    project: Project,
    branchId: string,
    changes: {
      expectedBaselineRevision?: number;
      desktop?: ViewMode;
      mobile?: ViewMode;
      preserveRules?: boolean;
    },
  ) {
    const s = this.store;
    return s.transaction(() => {
      if (
        s.get(
          `SELECT id FROM runs WHERE project_id=? AND status IN ${activeStates}`,
          project.id,
        )
      )
        throw new HttpError(409, "请先完成当前任务。");
      const branch = s.get<{
        head_node_id: string;
        candidate_version_id: string | null;
      }>(
        "SELECT * FROM workflow_branches WHERE project_id=? AND id=?",
        project.id,
        branchId,
      );
      if (!branch) throw new HttpError(404, "找不到方案。");
      const fresh = s.get<Project>(
        "SELECT * FROM projects WHERE id=?",
        project.id,
      )!;
      const current = s.get<Version>(
        "SELECT * FROM versions WHERE id=? AND project_id=?",
        fresh.current_version,
        project.id,
      );
      const adopted =
        current?.app_mode === "app" && current.branch_id === branchId;
      if (
        adopted &&
        changes.expectedBaselineRevision !== undefined &&
        (fresh.baseline_revision || 0) !== changes.expectedBaselineRevision
      )
        throw new HttpError(409, "当前作品已变化，请刷新后再调整布局。");
      const draft = this.draft(project.id, branchId);
      const base = adopted
        ? appDefinitionSchema.parse(JSON.parse(current.app_definition!))
        : draft;
      const views = {
        desktop: changes.desktop ?? base.views.desktop,
        mobile: changes.mobile ?? base.views.mobile,
      };
      const definition = appDefinitionSchema.parse({ ...base, views });
      const { html, report: verification } = compile(definition);
      const versionId = id(),
        nodeId = id(),
        json = JSON.stringify(definition),
        report = JSON.stringify(verification);
      s.exec(
        "INSERT INTO versions(id,project_id,number,parent_id,html,requirements,summary,assumptions,created_at,title,branch_id,source_node_id,app_mode,app_definition,verification_report) VALUES(?,?,(SELECT COALESCE(MAX(number),0)+1 FROM versions WHERE project_id=?),?,?,?,'调整应用布局',?,?,?,?,?,'app',?,?)",
        versionId,
        project.id,
        project.id,
        adopted ? current.id : branch.candidate_version_id,
        html,
        adopted ? current.requirements : fresh.requirements,
        adopted ? current.assumptions : "[]",
        now(),
        definition.name,
        branchId,
        nodeId,
        json,
        report,
      );
      s.exec(
        "INSERT INTO workflow_nodes(id,project_id,branch_id,parent_id,kind,status,version_id,created_at) VALUES(?,?,?,?,'layout','ready',?,?)",
        nodeId,
        project.id,
        branchId,
        branch.head_node_id,
        versionId,
        now(),
      );
      s.exec(
        "UPDATE workflow_branches SET candidate_version_id=?,head_node_id=? WHERE id=? AND project_id=?",
        versionId,
        nodeId,
        branchId,
        project.id,
      );
      const updatedDraft = { ...draft, views };
      s.exec(
        "UPDATE app_drafts SET definition_json=?,last_verification_json=?,updated_at=? WHERE branch_id=? AND project_id=?",
        JSON.stringify(updatedDraft),
        JSON.stringify(verifyAppDefinition(updatedDraft)),
        now(),
        branchId,
        project.id,
      );
      if (adopted) {
        s.exec(
          "UPDATE versions SET adopted_at=? WHERE id=? AND project_id=?",
          now(),
          versionId,
          project.id,
        );
        s.exec(
          "UPDATE projects SET current_version=?,baseline_revision=baseline_revision+1 WHERE id=?",
          versionId,
          project.id,
        );
      }
      return {
        baselineRevision: (fresh.baseline_revision || 0) + Number(adopted),
        version: s.get<Version>(
          "SELECT * FROM versions WHERE id=? AND project_id=?",
          versionId,
          project.id,
        )!,
        definition,
        verification,
        adopted,
      };
    });
  }
  restore(project: Project, version: Version) {
    return this.store.transaction(() => {
      const s = this.store;
      if (
        s.get(
          `SELECT id FROM runs WHERE project_id=? AND status IN ${activeStates}`,
          project.id,
        )
      )
        throw new HttpError(409, "请先完成或停止当前任务，再恢复版本。");
      const fresh = s.get<Project>(
        "SELECT * FROM projects WHERE id=?",
        project.id,
      )!;
      const versionId = id();
      const number = s.get<{ n: number }>(
        "SELECT COALESCE(max(number),0)+1 n FROM versions WHERE project_id=?",
        project.id,
      )!.n;
      const summary = `恢复自版本 ${version.number}`;
      s.exec(
        "INSERT INTO versions(id,project_id,number,parent_id,restored_from,html,requirements,summary,assumptions,created_at,title,branch_id,source_node_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        versionId,
        project.id,
        number,
        fresh.current_version,
        version.id,
        version.html,
        version.requirements,
        summary,
        version.assumptions,
        now(),
        version.title || fresh.title,
        null,
        null,
      );
      s.exec(
        "UPDATE projects SET title=?,current_version=?,requirements=?,clarified=0,baseline_revision=baseline_revision+1 WHERE id=?",
        version.title || fresh.title,
        versionId,
        version.requirements,
        project.id,
      );
      s.message(
        project.id,
        "assistant",
        `已恢复版本 ${version.number}，保存为版本 ${number}。之前的版本都已保留。`,
        null,
        versionId,
      );
      s.ensureWorkflow(project.id);
      const branchId = id(),
        nodeId = id();
      s.exec(
        "INSERT INTO workflow_branches(id,project_id,name,source_node_id,candidate_version_id,created_at,head_node_id) VALUES(?,?,?,?,?,?,?)",
        branchId,
        project.id,
        `恢复自 v${version.number}`,
        version.source_node_id || null,
        versionId,
        now(),
        nodeId,
      );
      s.exec(
        "INSERT INTO workflow_nodes(id,project_id,branch_id,parent_id,kind,status,version_id,created_at) VALUES(?,?,?,?,'restore','ready',?,?)",
        nodeId,
        project.id,
        branchId,
        version.source_node_id || null,
        versionId,
        now(),
      );
      s.exec(
        "UPDATE versions SET adopted_at=?,branch_id=?,source_node_id=?,app_mode=?,app_definition=?,verification_report=? WHERE id=? AND project_id=?",
        now(),
        branchId,
        nodeId,
        version.app_mode,
        version.app_definition,
        version.verification_report,
        versionId,
        project.id,
      );
      if (version.app_mode === "app" && version.app_definition)
        s.exec(
          "INSERT INTO app_drafts(branch_id,project_id,definition_json,last_verification_json,updated_at) VALUES(?,?,?,?,?)",
          branchId,
          project.id,
          version.app_definition,
          version.verification_report,
          now(),
        );
      return {
        id: versionId,
        branchId,
        nodeId,
        baselineRevision: (fresh.baseline_revision || 0) + 1,
      };
    });
  }
}
