import { useEffect, useState } from "react";
import { newBrief } from "../../shared/discovery";
import { api, type Version } from "../App";
import {
  evaluateRulesOnStatusChange,
  type AppDefinition,
  type AppRecord,
  type AppTask,
  type AutomationRule,
  type BusinessAction,
  type VerificationReport,
  type ViewMode,
} from "../../shared/appModel";
import type { JevDecision } from "../../server/jev";
import { BoardView, Task } from "./BoardView";
import { ListView } from "./ListView";
import { RuleConfirmCard } from "./RuleConfirmCard";
import { VoiceComposer } from "./VoiceComposer";
type Data = { records: AppRecord[]; tasks: AppTask[] };
type State = Data & {
  activeAdoptedDefinition: AppDefinition | null;
  baselineRevision: number;
  definition: AppDefinition;
  pendingRule: AutomationRule | null;
  lastVerification: VerificationReport | null;
};
type Props = {
  loading: boolean;
  branchId: string;
  version: Version | null;
  candidate: boolean;
  old: boolean;
  restore: () => void;
  adopt: () => void;
  refresh: () => Promise<void>;
  research: (text: string) => void;
  generated: (node: string) => void;
  tab: string;
  html: (text: string) => void;
  asr: boolean;
  busy: boolean;
  error?: string | null;
  versions: Pick<Version, "id" | "number" | "summary">[];
  preview: (id: string) => void;
};
function write<T>(path: string, data: object = {}, method = "POST") {
  return api<T>(path, {
    method,
    body: JSON.stringify({ ...data, requestKey: crypto.randomUUID() }),
  });
}
const sources = {
  direct_selection: "直接选择",
  remote: "远端 Jev",
  local_bounded: "本地快速决策",
};
export function AppWorkbench(p: Props) {
  const [requestText, setRequestText] = useState("");
  const { branchId, version, candidate, old } = p;
  const [state, set] = useState<State>(),
    [trial, copy] = useState<Data>(),
    [toast, show] = useState<BusinessAction>(),
    [decision, focus] = useState<JevDecision>(),
    [feed, log] = useState<string[]>([]);
  const [selected, pick] = useState<string>(),
    [status, mark] = useState<string>(),
    [error, warn] = useState(""),
    [waiting, wait] = useState(false);
  const [panel, open] = useState(""),
    [phone, resize] = useState(false),
    [narrow, narrowTo] = useState(matchMedia("(max-width:680px)").matches),
    [views, override] = useState<Partial<AppDefinition["views"]>>({}),
    [locked, lock] = useState(false);
  const read = () =>
    api<State>("/app/state?branchId=" + encodeURIComponent(branchId));
  useEffect(() => {
    const m = matchMedia("(max-width:680px)"),
      sync = () => narrowTo(m.matches);
    m.addEventListener("change", sync);
    return () => m.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    let active = true;
    copy(undefined);
    show(undefined);
    open("");
    override({});
    read()
      .then((s) => {
        if (active) {
          set(s);
          if (candidate || old) copy(structuredClone(s));
        }
      })
      .catch((e) => warn(e.message));
    return () => {
      active = false;
    };
  }, [version?.id, candidate, old]);
  async function run(fn: () => Promise<void>) {
    if (waiting) return;
    wait(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const isolated = candidate || old;
  if (p.loading || !state || (isolated && !trial))
    return <p>{error || "正在打开工作台…"}</p>;
  const live = state;
  const def: AppDefinition =
    isolated && version?.app_definition
      ? JSON.parse(version.app_definition)
      : state.activeAdoptedDefinition || state.definition;
  const pendingGeneration =
    !isolated && state.activeAdoptedDefinition
      ? state.definition.rules.filter(
          (rule) =>
            !def.rules.some(
              (active) =>
                active.id === rule.id &&
                JSON.stringify(active) === JSON.stringify(rule),
            ),
        )
      : [];
  const report: VerificationReport | null = isolated
    ? version?.verification_report
      ? JSON.parse(version.verification_report)
      : null
    : (state.lastVerification ??
      (version?.verification_report
        ? JSON.parse(version.verification_report)
        : null));
  const { records, tasks } = isolated ? trial! : state;
  const viewport = phone || narrow ? "mobile" : "desktop";
  const viewMode = views[viewport] ?? def.views[viewport];
  function view(v: ViewMode) {
    override({ ...views, [viewport]: v });
  }
  function select(s: string, id?: string) {
    mark(s);
    pick(id);
  }
  async function undo(id: string) {
    await write("/app/actions/" + id + "/undo");
    set(await read());
    show(undefined);
    mark(undefined);
    pick(undefined);
  }
  function send(text: string, utteranceId?: string) {
    if (newBrief(text.trim())) return p.research(text.trim());
    void run(async () => {
      const { decision: d, stateHint } = await write<{
        decision: JevDecision;
        stateHint: { undoActionId?: string };
      }>("/jev/decide", {
        text,
        utteranceId,
        branchId,
        viewMode,
        selectedRecordId: selected,
        selectedStatus: status,
      });
      const names = {
        kanban: "看板",
        table: "列表",
        interactive_html: "交互网页游戏",
        showcase_html: "展示网页",
        no_match: "请手动选择",
        create_rule: "确认自动化规则",
        try_once: "仅试用一次",
        undo_action: "撤销最近操作",
        undo_draft: "撤销草稿",
        layout_change: "调整布局",
        clarify: "需要确认",
        status: "状态",
        record: "职位",
      };
      log((f) => [
        ...f.slice(-3),
        text + " · " + sources[d.source] + " · " + names[d.selectedId],
      ]);
      setRequestText(text);
      focus(d);
      if (d.targetStatus) select(d.targetStatus, d.recordId);
      if (d.selectedId === "kanban" || d.selectedId === "table")
        view(d.selectedId);
      if (d.selectedId === "layout_change") {
        await write("/app/layout", {
          branchId,
          expectedBaselineRevision: live.baselineRevision,
          desktop: d.viewportScope === "mobile" ? undefined : d.targetView,
          mobile: d.viewportScope === "desktop" ? undefined : d.targetView,
          preserveRules: d.preserveRules ?? true,
        });
        override({});
        lock(d.preserveRules ?? true);
        await p.refresh();
      }
      if (d.selectedId === "undo_action" && stateHint.undoActionId)
        await undo(stateHint.undoActionId);
      set(await read());
    });
  }
  function generate() {
    return write<{ nodeId: string; runId: string }>(
      "/app/branches/" + branchId + "/generate",
      { prompt: "生成求职进度应用，保留已确认的规则与视图" },
    ).then((r) => p.generated(r.nodeId));
  }
  function move(record: AppRecord, s: string) {
    if (isolated) {
      const created = evaluateRulesOnStatusChange({
        rules: def.rules,
        record,
        oldStatus: record.status,
        newStatus: s,
        existingTasks: tasks,
        nowIso: new Date().toISOString(),
        idFactory: () => crypto.randomUUID(),
      });
      copy({
        records: records.map((r) =>
          r.id === record.id ? { ...r, status: s } : r,
        ),
        tasks: [...tasks, ...created],
      });
      select(s, record.id);
      return;
    }
    void run(async () => {
      const { action } = await write<{ action: BusinessAction }>(
        "/app/records/" + record.id + "/status",
        { branchId, status: s, viewMode },
        "PATCH",
      );
      set(await read());
      select(s, record.id);
      show(action);
    });
  }
  function toggle(task: AppTask) {
    const completed = !task.completed;
    if (isolated)
      copy({
        records,
        tasks: tasks.map((t) => (t.id === task.id ? { ...t, completed } : t)),
      });
    else
      void run(async () => {
        await write("/app/tasks/" + task.id, { completed }, "PATCH");
        set(await read());
      });
  }
  const props = {
    records,
    tasks,
    selected,
    status,
    select,
    move,
    toggle,
    statuses: def.statuses,
    disabled: waiting || old || p.busy,
  };
  const choice = decision?.selectedId;
  if (decision?.selectedId === "interactive_html") {
    return (
      <div className="bench">
        <section className="control visible">
          <h2>一起搭建</h2>
          <p>{feed.at(-1)}</p>
          <fieldset disabled={waiting || p.busy}>
            <div className="sheet">
              <button onClick={() => p.research(requestText)}>
                检索游戏方向
              </button>
              <button onClick={() => focus(undefined)}>取消</button>
            </div>
          </fieldset>
        </section>
        <section className="surface">
          <h2>交互网页游戏</h2>
          <p>{requestText}</p>
          <p>可在网页预览中操作，也可下载后离线游玩。</p>
        </section>
      </div>
    );
  }
  return (
    <div className="bench">
      <section className={"control " + (p.tab === "chat" ? "visible" : "")}>
        <h2>一起搭建</h2>
        {feed.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
        {p.versions.map((v) => (
          <button key={v.id} onClick={() => p.preview(v.id)}>
            v{v.number} · {v.summary}
          </button>
        ))}
        {(error || p.error) && <p role="alert">{error || p.error}</p>}
        {isolated ? (
          <p>正在查看版本副本。回到工作台可继续编辑规则。</p>
        ) : (
          <fieldset disabled={waiting || p.busy}>
            {state.pendingRule ? (
              <RuleConfirmCard
                key={state.pendingRule.id}
                rule={state.pendingRule}
                statuses={def.statuses}
                cancel={() =>
                  run(async () => {
                    await write("/app/rules/cancel", { branchId });
                    set(await read());
                    focus(undefined);
                  })
                }
                confirm={(toStatus, titleTemplate, make) =>
                  run(async () => {
                    await write("/app/rules/confirm", {
                      branchId,
                      toStatus,
                      titleTemplate,
                      generateCandidate: false,
                    });
                    set(await read());
                    focus(undefined);
                    if (make) await generate();
                  })
                }
              />
            ) : (
              <div className="sheet">
                {decision?.ambiguous ? (
                  <>
                    {decision.clarifyQuestion}
                    {decision.recordId && (
                      <button
                        onClick={() => {
                          pick(decision.recordId);
                          mark(undefined);
                          focus(undefined);
                        }}
                      >
                        仅此职位
                      </button>
                    )}
                    {def.statuses.map((s) => (
                      <button
                        key={s}
                        onClick={() => {
                          select(s);
                          focus(undefined);
                        }}
                      >
                        {s}列
                      </button>
                    ))}
                  </>
                ) : choice === "showcase_html" ? (
                  <>
                    展示网页适合介绍内容，工作台可以持续跟踪数据。
                    <button onClick={() => p.html(requestText)}>
                      切换到展示网页模式
                    </button>
                  </>
                ) : choice === "no_match" ? (
                  <>
                    请选择一种方式
                    <button onClick={() => view("kanban")}>看板视图</button>
                    <button onClick={() => view("table")}>列表视图</button>
                    <button onClick={() => p.html(requestText)}>
                      切换展示网页
                    </button>
                  </>
                ) : (
                  <>
                    当前用
                    {viewMode === "kanban" ? "看板追踪进度" : "列表浏览职位"}。
                    <button
                      onClick={() =>
                        view(viewMode === "table" ? "kanban" : "table")
                      }
                    >
                      换个看法
                    </button>
                  </>
                )}
              </div>
            )}
            <VoiceComposer send={send} asr={p.asr} />
            {!state.pendingRule && pendingGeneration.length === 0 && (
              <button onClick={() => run(generate)}>生成候选应用</button>
            )}
          </fieldset>
        )}
      </section>
      <section className={"surface " + (p.tab === "preview" ? "visible" : "")}>
        {(error || p.error) && <p role="alert">{error || p.error}</p>}
        {candidate && (
          <div className="sheet">
            正在试用方案候选 v{version?.number}
            （使用数据副本，试用操作不会修改已保存职位）
            <button
              onClick={() => {
                copy(structuredClone(state));
                pick(undefined);
                mark(undefined);
              }}
            >
              重置副本
            </button>
            <button onClick={() => open("code")}>查看代码</button>
            <button className="accent" disabled={p.busy} onClick={p.adopt}>
              采用为当前作品
            </button>
          </div>
        )}
        {old && <button onClick={p.restore}>恢复这个版本</button>}
        {isolated && <button onClick={() => p.preview("")}>回到工作台</button>}
        <h2>{def.name}</h2>
        <div className="row">
          <button
            aria-pressed={viewMode === "kanban"}
            onClick={() => view("kanban")}
          >
            看板
          </button>
          <button
            aria-pressed={viewMode === "table"}
            onClick={() => view("table")}
          >
            列表
          </button>
          <button
            aria-pressed={viewport === "desktop"}
            onClick={() => resize(false)}
          >
            桌面预览
          </button>
          <button
            aria-pressed={viewport === "mobile"}
            onClick={() => resize(true)}
          >
            手机预览
          </button>
          {version && (
            <>
              <button onClick={() => open(panel === "code" ? "" : "code")}>
                查看生成代码
              </button>
              <button
                onClick={() => open(panel === "offline" ? "" : "offline")}
              >
                离线预览
              </button>
            </>
          )}
        </div>
        {panel === "code" && <pre>{version?.html}</pre>}
        {panel === "offline" ? (
          <iframe
            title="生成应用离线预览"
            srcDoc={version?.html}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className={phone ? "compact" : ""}>
            {!isolated && (
              <details>
                <summary>新增职位</summary>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    void run(async () => {
                      await write("/app/records", {
                        branchId,
                        ...Object.fromEntries(new FormData(form)),
                        isSample: false,
                      });
                      set(await read());
                      form.reset();
                    });
                  }}
                >
                  <input required name="title" placeholder="职位名称" />
                  <select name="status">
                    {def.statuses.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <button disabled={waiting}>保存职位</button>
                </form>
              </details>
            )}
            {toast && !isolated && (
              <div className="sheet" role="status">
                刚才把「{toast.record_title}」从「{toast.old_value}」移到了「
                {toast.new_value}」
                <button onClick={() => run(() => undo(toast.id))}>撤销</button>
                <button
                  onClick={() =>
                    send("以后进入" + toast.new_value + "就加一条准备任务")
                  }
                >
                  设为以后规则
                </button>
              </div>
            )}
            {viewMode === "kanban" ? (
              <BoardView {...props} />
            ) : (
              <ListView {...props} />
            )}
            <section aria-label="准备任务" className="sheet">
              <strong>准备任务 · {tasks.length}</strong>
              {tasks.map((task) => (
                <Task key={task.id} task={task} {...props} />
              ))}
            </section>
          </div>
        )}
        <div className="sheet">
          <strong>
            {isolated ? "版本规则" : "当前生效规则"}{" "}
            {(locked || version?.summary === "调整应用布局") &&
              def.rules.length > 0 &&
              "· 规则已锁定"}
          </strong>
          {def.rules.map((r) => (
            <p key={r.id}>
              进入「{r.trigger.toStatus}」→ {r.action.titleTemplate}
            </p>
          ))}
          {pendingGeneration.length > 0 && (
            <section>
              <strong>草稿待生成规则</strong>
              {pendingGeneration.map((r) => (
                <p key={r.id}>
                  进入「{r.trigger.toStatus}」→ {r.action.titleTemplate}
                </p>
              ))}
              <button disabled={waiting} onClick={() => run(generate)}>
                生成候选应用
              </button>
            </section>
          )}
          {report ? (
            report.checks.map((c) => (
              <p key={c.id}>
                {c.passed ? "通过" : "未通过"} · {c.detail}
              </p>
            ))
          ) : (
            <p>尚未运行规则验证</p>
          )}
        </div>
      </section>
    </div>
  );
}
