import { Discovery, research } from "./components/Discovery";
import { newBrief } from "../shared/discovery";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUp,
  Atom,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Code2,
  Coffee,
  Compass,
  Eye,
  FileCode2,
  GitBranch,
  History,
  LoaderCircle,
  LogOut,
  MessageSquare,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  WandSparkles,
  X,
} from "lucide-react";

function GitBranchIcon() {
  return <GitBranch size={18} />;
}

type Run = { id: string; status: string; error: string | null };
type Message = {
  id: string;
  role: string;
  content: string;
  version_id: string | null;
  created_at: string;
};
type VersionInfo = {
  adopted_at: string | null;
  app_mode: "html" | "app";
  branch_id?: string | null;
  id: string;
  number: number;
  summary: string;
  created_at: string;
};
export type Version = VersionInfo & {
  app_definition: string | null;
  verification_report: string | null;
  html: string;
  requirements: string;
  branch_id?: string | null;
};
type Snapshot = {
  project: {
    id: string;
    title: string;
    current_version: string | null;
    baseline_revision?: number;
  };
  messages: Message[];
  versions: VersionInfo[];
  run: Run | null;
  service: {
    ready: boolean;
    reason: string | null;
    model: string;
    dailyRemaining: number;
    asrConfigured: boolean;
  };
};
type WorkflowNode = {
  id: string;
  branch_id: string;
  parent_id: string | null;
  kind: string;
  status: string;
  prompt: string;
  version_id: string | null;
};
type WorkflowBranch = {
  id: string;
  name: string;
  source_node_id: string | null;
  head_node_id: string | null;
  candidate_version_id: string | null;
};
type WorkflowMessage = {
  id: string;
  node_id: string;
  role: string;
  content: string;
  created_at: string;
};
const busyStates = [
  "accepted",
  "generating",
  "checking",
  "repairing",
  "stopping",
];
const labels: Record<string, string> = {
  accepted: "准备开始",
  generating: "正在构建",
  checking: "检查网页",
  repairing: "尝试修复",
  stopping: "正在停止",
  completed: "已完成",
  awaiting_input: "等待补充",
  failed: "生成失败",
  cancelled: "已停止",
  interrupted: "已中断",
};
const examples = [
  {
    icon: Coffee,
    type: "品牌介绍",
    title: "一家有温度的咖啡店",
    text: "帮我为一家独立咖啡店设计介绍网页，温暖的米白色和咖啡色，包含品牌故事、特色咖啡和营业信息。店名和地址先写待补充。",
    className: "coffee",
  },
  {
    icon: Compass,
    type: "个人主页",
    title: "让作品替你说话",
    text: "做一个独立设计师的个人作品集网页，简洁的黑白风格，包含个人介绍、作品展示占位和联系信息待补充。",
    className: "portfolio",
  },
  {
    icon: Sparkles,
    type: "产品发布",
    title: "给新想法一个舞台",
    text: "为一个名叫 Flow 的笔记工具设计产品介绍页，用清爽的绿色，包含主视觉、功能介绍和常见问题，不要编造用户评价和经营数据。",
    className: "product",
  },
];
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  const data = await response.json();
  if (!response.ok)
    throw new ApiError(response.status, data.error || "操作失败，请稍后重试。");
  return data as T;
}
function Brand({ small = false }: { small?: boolean }) {
  return (
    <div className={`brand ${small ? "small" : ""}`}>
      <span className="brand-mark">
        <Atom size={small ? 20 : 26} strokeWidth={1.65} />
      </span>
      <strong>
        toy<span className="brand-dot">.</span>
      </strong>
    </div>
  );
}
function relativeDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

import { AppWorkbench } from "./components/AppWorkbench";
export default function App() {
  const [mode, setMode] = useState<"html" | "app">("app");
  const [drawer, setDrawer] = useState(false);
  const generating = useRef<string | null>(null);
  function preview(id: string) {
    const v = snapshot?.versions.find((v) => v.id === id);
    const branch = workflow?.branches.find(
      (b) => b.candidate_version_id === id,
    );
    if (branch) {
      setWorkflowBranch(branch.id);
      setWorkflowNode(branch.head_node_id);
    }
    setMode(v?.app_mode ?? "html");
    setSelected(id);
    setDrawer(false);
    setTab("preview");
  }
  function generated(node: string) {
    generating.current = node;
    setWorkflowNode(node);
    void load();
  }
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [booting, setBooting] = useState(true);
  const [code, setCode] = useState("");
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState(false);
  const [help, setHelp] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState<Version | null>(null);
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [tab, setTab] = useState<"chat" | "preview">("preview");
  const [workflow, setWorkflow] = useState<{
    branches: WorkflowBranch[];
    nodes: WorkflowNode[];
    baselineRevision: number;
  } | null>(null);
  const [workflowBranch, setWorkflowBranch] = useState<string | null>(null);
  const [workflowNode, setWorkflowNode] = useState<string | null>(null);
  const [workflowMessages, setWorkflowMessages] = useState<WorkflowMessage[]>(
    [],
  );

  const [reload, setReload] = useState(0);
  const [activity, setActivity] = useState("");
  const chatEnd = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const current = useRef<string | null>(null);
  const requestRef = useRef<{ prompt: string; key: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const data = await api<Snapshot>("/project");
      setSnapshot(data);
      const tree = await api<{
        branches: WorkflowBranch[];
        nodes: WorkflowNode[];
        baselineRevision: number;
      }>("/workflow/tree");
      setWorkflow(tree);
      const active = data.versions.find(
        (v) => v.id === data.project.current_version,
      );
      const initial =
        tree.branches.find((b) => b.id === active?.branch_id) ??
        tree.branches[0];
      if (!workflowBranch && initial) setWorkflowBranch(initial.id);
      const candidate = tree.nodes.find(
        (n) => n.id === generating.current,
      )?.version_id;
      if (candidate) {
        generating.current = null;
        setSelected(candidate);
        setMode(
          data.versions.find((v) => v.id === candidate)?.app_mode ?? "html",
        );
        setDrawer(false);
        setTab("preview");
      }
      if (!workflowNode && initial) setWorkflowNode(initial.head_node_id);
      if (current.current !== data.project.current_version) {
        setMode(active?.app_mode ?? "app");
        current.current = data.project.current_version;
        setSelected(data.project.current_version);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setSnapshot(null);
      else setError(e instanceof Error ? e.message : "连接失败");
    } finally {
      setBooting(false);
    }
  }, [workflowBranch, workflowNode]);
  useEffect(() => {
    if (!workflowBranch) return;
    api<{ messages: WorkflowMessage[] }>(
      `/workflow/branches/${workflowBranch}/messages`,
    )
      .then((data) => setWorkflowMessages(data.messages))
      .catch((e) =>
        setError(e instanceof Error ? e.message : "读取方案讨论失败"),
      );
  }, [workflowBranch, workflow?.nodes.length]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setHistory(false);
        setHelp(false);
        setDrawer(false);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  const busy = !!snapshot?.run && busyStates.includes(snapshot.run.status);
  useEffect(() => {
    if (!snapshot?.run || !busy) return;
    const events = new EventSource(`/api/runs/${snapshot.run.id}/events`);
    events.onmessage = (event) => {
      const data = JSON.parse(event.data);
      setActivity(data.detail);
    };
    events.addEventListener("done", () => {
      events.close();
      void load();
    });
    const fallback = setInterval(() => {
      void load();
    }, 5000);
    return () => {
      events.close();
      clearInterval(fallback);
    };
  }, [snapshot?.run?.id, busy, load]);
  useEffect(() => {
    if (!selected) {
      setVersion(null);
      return;
    }
    const controller = new AbortController();
    setVersion(null);
    api<Version>(`/versions/${selected}`, { signal: controller.signal })
      .then(setVersion)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [selected]);
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [snapshot?.messages.length, activity]);
  async function login(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      await api("/login", { method: "POST", body: JSON.stringify({ code }) });
      await load();
      setCode("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  const [planning, plan] = useState<{
    text: string;
    branchId: string;
    initial: ReturnType<typeof research>;
  }>();
  function begin(text: string) {
    if (busy || pending) return;
    if (workflowBranch)
      plan({
        text,
        branchId: workflowBranch,
        initial: research(text, workflowBranch),
      });
  }
  async function send(event?: FormEvent, confirmed?: string) {
    event?.preventDefault();
    if ((!confirmed && !draft.trim()) || busy || pending) return;
    const branch = workflow?.branches.find((b) => b.id === workflowBranch);
    const prior =
      workflow?.nodes.filter((n) => n.branch_id === workflowBranch) ?? [];
    if (
      !confirmed &&
      workflowBranch &&
      ((!branch?.candidate_version_id &&
        !prior.some((n) => n.kind !== "root")) ||
        (newBrief(draft.trim()) &&
          !prior.some((n) =>
            n.prompt.startsWith("【新建已确认】\n" + draft.trim() + "\n方案："),
          )))
    )
      return begin(draft.trim());
    setPending(true);
    setError("");
    setActivity("");
    const prompt = confirmed ?? draft.trim();
    if (requestRef.current?.prompt !== prompt)
      requestRef.current = { prompt, key: crypto.randomUUID() };
    try {
      if (workflowBranch) {
        const result = await api<{ nodeId: string }>(
          `/workflow/branches/${workflowBranch}/advance`,
          {
            method: "POST",
            body: JSON.stringify({
              prompt,
              requestKey: requestRef.current.key,
            }),
          },
        );
        generating.current = result.nodeId;
        setWorkflowNode(result.nodeId);
        requestRef.current = null;
        setDraft("");
        await load();
        return;
      }
      await api("/runs", {
        method: "POST",
        body: JSON.stringify({ prompt, requestKey: requestRef.current.key }),
      });
      requestRef.current = null;
      setDraft("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  async function discussNode() {
    if (!workflowNode || !draft.trim()) return;
    setPending(true);
    try {
      await api(`/workflow/nodes/${workflowNode}/messages`, {
        method: "POST",
        body: JSON.stringify({ content: draft.trim() }),
      });
      setDraft("");
      const data = await api<{ messages: WorkflowMessage[] }>(
        `/workflow/branches/${workflowBranch}/messages`,
      );
      setWorkflowMessages(data.messages);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存讨论失败");
    } finally {
      setPending(false);
    }
  }
  async function askNodeAI() {
    if (!workflowNode || !workflowBranch || !draft.trim()) return;
    const content = draft.trim();
    setPending(true);
    try {
      const result = await api<{ nodeId: string }>(
        `/workflow/nodes/${workflowNode}/replies`,
        {
          method: "POST",
          body: JSON.stringify({ content, requestKey: crypto.randomUUID() }),
        },
      );
      setWorkflowNode(result.nodeId);
      setDraft("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "AI 回复失败");
    } finally {
      setPending(false);
    }
  }
  async function forkBranch() {
    if (!workflowNode) return;
    const name = window.prompt(
      "给新方案起个名字",
      `方案 ${String.fromCharCode(65 + (workflow?.branches.length || 0))}`,
    );
    if (!name?.trim()) return;
    setPending(true);
    try {
      const result = await api<{ branchId: string; nodeId: string }>(
        "/workflow/branches",
        {
          method: "POST",
          body: JSON.stringify({
            sourceNodeId: workflowNode,
            name: name.trim(),
          }),
        },
      );
      await load();
      setWorkflowBranch(result.branchId);
      setWorkflowNode(result.nodeId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建分支失败");
    } finally {
      setPending(false);
    }
  }
  async function adoptCandidate(id?: string) {
    const candidate =
      id ??
      workflow?.branches.find((branch) => branch.id === workflowBranch)
        ?.candidate_version_id;
    if (!candidate || !workflow) return;

    setPending(true);
    try {
      await api(`/workflow/versions/${candidate}/adopt`, {
        method: "POST",
        body: JSON.stringify({
          expectedBaselineRevision: workflow.baselineRevision,
        }),
      });
      setDrawer(false);
      await load();
      setSelected(candidate);
      setTab("preview");
    } catch (e) {
      setError(e instanceof Error ? e.message : "采用方案失败");
    } finally {
      setPending(false);
    }
  }
  async function stop() {
    if (!snapshot?.run) return;
    setPending(true);
    try {
      await api(`/runs/${snapshot.run.id}/stop`, { method: "POST" });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  async function restore() {
    if (!selected || busy) return;
    setPending(true);
    try {
      const restored = await api<{
        id: string;
        branchId: string;
        nodeId: string;
      }>(`/versions/${selected}/restore`, { method: "POST" });
      setWorkflowBranch(restored.branchId);
      setWorkflowNode(restored.nodeId);
      setSelected(restored.id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  async function logout() {
    try {
      await api("/logout", { method: "POST" });
      setSnapshot(null);
      setSelected(null);
      current.current = null;
      setWorkflowBranch(null);
      setWorkflowNode(null);
      setWorkflow(null);
      setMode("app");
      setDraft("");
      setWorkflowMessages([]);
      generating.current = null;
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (booting)
    return (
      <div className="boot">
        <Brand />
        <LoaderCircle className="spin" />
        <p>正在打开你的工作空间</p>
      </div>
    );
  if (!snapshot)
    return (
      <main className="login-page">
        <nav>
          <Brand />
          <span className="pilot-badge">PRIVATE BETA</span>
        </nav>
        <div className="login-main">
          <section className="login-copy">
            <div className="eyebrow">
              <span />
              从想法，到第一件作品
            </div>
            <h1>
              你负责想象。
              <br />
              <span>让我们来构建。</span>
            </h1>
            <p>
              用自然的语言，创造属于你的网页。
              <br />
              从一句想法开始，在每一次对话中让它更好。
            </p>
            <div className="login-benefits">
              <span>
                <WandSparkles size={17} /> 对话即创作
              </span>
              <span>
                <Eye size={17} /> 随时看见结果
              </span>
              <span>
                <History size={17} /> 每一步都可回溯
              </span>
            </div>
            <div className="login-art">
              <div className="art-window">
                <div className="window-dots">
                  <i />
                  <i />
                  <i />
                </div>
                <div className="art-overline">YOUR NEXT BIG IDEA</div>
                <div className="art-title">
                  Small idea.
                  <br />
                  <em>Beautiful beginning.</em>
                </div>
                <div className="art-line" />
                <div className="art-line short" />
                <div className="art-button">
                  Made with imagination <ArrowRight size={14} />
                </div>
                <div className="art-orbit">
                  <Atom size={115} strokeWidth={0.65} />
                </div>
              </div>
              <div className="art-chat">
                <Sparkles size={16} /> “把这个想法变成一个网页。”
              </div>
            </div>
          </section>
          <section className="login-card">
            <span className="card-icon">
              <ArrowRight size={24} />
            </span>
            <h2>开始你的创作</h2>
            <p>输入邀请码，进入专属工作空间。</p>
            <form onSubmit={login}>
              <label htmlFor="invite">邀请码</label>
              <input
                id="invite"
                type="password"
                autoComplete="off"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="输入你的专属邀请码"
                required
                maxLength={200}
              />
              {error && (
                <div className="inline-error" role="alert">
                  {error}
                </div>
              )}
              <button
                className="primary login-submit"
                disabled={pending || !code.trim()}
              >
                {pending ? (
                  <LoaderCircle className="spin" size={18} />
                ) : (
                  <>
                    进入工作空间 <ArrowRight size={17} />
                  </>
                )}
              </button>
            </form>
            <button
              className="primary login-submit"
              disabled={pending}
              onClick={async () => {
                setPending(true);
                try {
                  await api("/guest", { method: "POST" });
                  await load();
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setPending(false);
                }
              }}
            >
              免注册立即体验
            </button>
            <div className="login-note">
              <ShieldCheck size={17} />
              <span>
                你的对话和作品保存在独立空间。
                <br />
                再次输入相同邀请码，即可继续创作。
              </span>
            </div>
            <div className="login-bottom">访客体验使用独立空间</div>
          </section>
        </div>
        <footer>
          Built for your next idea.<span>toy · 2026</span>
        </footer>
      </main>
    );

  const isCurrent =
    !!version && version.id === snapshot.project.current_version;
  const isCandidate =
    !!version &&
    !isCurrent &&
    !version.adopted_at &&
    !!workflow?.branches.some((b) => b.candidate_version_id === version.id);
  const modes = (
    <div className="modes">
      {(["app", "html"] as const).map((m) => (
        <button
          key={m}
          aria-pressed={mode === m}
          onClick={() => {
            if (m !== mode) {
              setSelected(
                snapshot.versions.find(
                  (v) =>
                    v.app_mode === m &&
                    v.id === snapshot.project.current_version,
                )?.id ?? null,
              );
            }
            setMode(m);
            setTab("preview");
          }}
        >
          {m === "app" ? "应用工作台" : "展示网页"}
        </button>
      ))}
    </div>
  );
  const isOld = !!selected && !isCurrent && !isCandidate;
  return (
    <div className="app-shell">
      {planning && planning.branchId === workflowBranch && (
        <Discovery
          {...planning}
          cancel={() => plan(undefined)}
          confirm={(prompt) => {
            plan(undefined);
            setMode("html");
            setSelected(null);
            setTab("chat");
            setDraft(prompt);
            void send(undefined, prompt);
          }}
        />
      )}
      <aside className="sidebar">
        <Brand small />
        <div className="workspace-label">
          个人工作空间 <ChevronDown size={14} />
        </div>
        {modes}
        <button className="nav-item" onClick={() => setDrawer(true)}>
          <GitBranchIcon />
          步骤历史
        </button>{" "}
        <button className="nav-item" onClick={() => setHistory(true)}>
          <History size={18} /> 版本历史{" "}
          <span className="count">{snapshot.versions.length}</span>
        </button>
        <div className="sidebar-section">当前项目</div>
        <div className="project-item">
          <span className="project-dot" /> <span>{snapshot.project.title}</span>
        </div>
        <div className="sidebar-tip">
          <span className="tiny-spark">
            <Sparkles size={17} />
          </span>
          <strong>好作品，从好想法开始</strong>
          <p>
            描述你想要的效果，
            <br />
            剩下的交给 toy。
          </p>
          <button onClick={() => setHelp(true)}>
            了解如何创作 <ArrowRight size={13} />
          </button>
        </div>
        <div className="sidebar-bottom">
          <button className="nav-item" onClick={() => setHelp(true)}>
            <CircleHelp size={17} /> 使用指南
          </button>
          <div className="profile">
            <span className="avatar">C</span>
            <div>
              <strong>受邀创作者</strong>
              <small>个人试用空间</small>
            </div>
            <button
              className="icon-button"
              title="退出工作空间"
              aria-label="退出工作空间"
              onClick={() => void logout()}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          {modes}
          <button
            className="button subtle steps"
            onClick={() => setDrawer(true)}
          >
            分支步骤
          </button>{" "}
          <div className="top-actions">
            <span className={`status-pill ${busy ? "working" : ""}`}>
              <i />
              {busy ? labels[snapshot.run!.status] : "已保存"}
            </span>
            <button
              className="button subtle history-top"
              aria-label="查看版本历史"
              onClick={() => setHistory(true)}
            >
              <History size={15} />
              <span>历史</span>
            </button>
            <a
              className={`button download ${!selected ? "disabled" : ""}`}
              href={selected ? `/api/versions/${selected}/download` : undefined}
              aria-disabled={!selected}
            >
              <ArrowDownToLine size={15} />
              <span>{isCandidate ? "下载候选" : "下载网页"}</span>
            </a>
            <button
              className="icon-button mobile-logout"
              aria-label="退出当前空间"
              onClick={() => void logout()}
            >
              <LogOut size={16} />
            </button>
          </div>
        </header>
        <div className="mobile-tabs">
          <button
            className={drawer ? "active" : ""}
            onClick={() => setDrawer(true)}
          >
            <GitBranchIcon /> 步骤
          </button>
          <button
            className={tab === "chat" ? "active" : ""}
            onClick={() => setTab("chat")}
          >
            <MessageSquare size={15} /> 控制
          </button>
          <button
            className={tab === "preview" ? "active" : ""}
            onClick={() => setTab("preview")}
          >
            <Eye size={15} /> 预览
          </button>
        </div>
        <main className="workspace">
          {drawer && (
            <div className="modal-backdrop" onClick={() => setDrawer(false)}>
              <section
                role="dialog"
                aria-label="步骤与分支"
                className="workflow-panel mobile-visible"
                onClick={(e) => e.stopPropagation()}
              >
                <button className="button" onClick={() => setDrawer(false)}>
                  关闭步骤
                </button>
                <div className="workflow-title">
                  <div>
                    <strong>生成步骤</strong>
                    <small>方案互相独立，采用后才更新当前作品</small>
                  </div>
                  <button
                    className="button subtle"
                    disabled={pending || !workflowNode}
                    onClick={() => void forkBranch()}
                  >
                    ＋ 新建分支
                  </button>
                </div>
                <div className="branch-switcher">
                  {workflow?.branches.map((branch) => (
                    <button
                      key={branch.id}
                      className={workflowBranch === branch.id ? "active" : ""}
                      onClick={() => {
                        setWorkflowBranch(branch.id);
                        setWorkflowNode(branch.head_node_id);
                      }}
                    >
                      {branch.name}
                      {branch.candidate_version_id && (
                        <span>
                          {branch.candidate_version_id ===
                          snapshot.project.current_version
                            ? "当前"
                            : "候选"}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                <div className="workflow-tree">
                  {workflow?.branches
                    .filter((branch) => branch.id === workflowBranch)
                    .map((branch) => (
                      <div key={branch.id}>
                        {workflow?.nodes
                          .filter((node) => node.branch_id === branch.id)
                          .map((node, index) => (
                            <button
                              key={node.id}
                              className={`workflow-node ${workflowNode === node.id ? "selected" : ""}`}
                              style={{
                                marginLeft: `${Math.min(index, 4) * 14}px`,
                              }}
                              onClick={() => setWorkflowNode(node.id)}
                            >
                              <span className={`node-state ${node.status}`} />{" "}
                              <span>
                                {node.kind === "root"
                                  ? "项目起点"
                                  : node.kind === "fork"
                                    ? "分支起点"
                                    : node.kind === "discussion"
                                      ? "节点讨论"
                                      : "网页生成"}
                              </span>
                              <small>
                                {node.status === "completed"
                                  ? "已完成"
                                  : node.status === "running" ||
                                      node.status === "accepted"
                                    ? "进行中"
                                    : node.status === "failed"
                                      ? "失败"
                                      : "待执行"}
                              </small>
                            </button>
                          ))}
                        <div className="workflow-next">
                          预计：预览确认 → 保存方案
                        </div>
                        {branch.candidate_version_id &&
                          branch.candidate_version_id !==
                            snapshot.project.current_version && (
                            <>
                              <button
                                className="button subtle adopt-button"
                                onClick={() => {
                                  preview(branch.candidate_version_id!);
                                  setTab("preview");
                                }}
                              >
                                预览候选网页
                              </button>
                              <button
                                className="primary adopt-button"
                                disabled={pending || busy}
                                onClick={() => void adoptCandidate()}
                              >
                                采用为当前作品
                              </button>
                            </>
                          )}
                      </div>
                    ))}
                </div>
                <div className="workflow-discussion">
                  <strong>节点讨论</strong>
                  <small>
                    讨论不会自动修改网页；需要改动时，使用下方“生成候选”。
                  </small>
                  {workflowMessages
                    .filter((m) => !workflowNode || m.node_id === workflowNode)
                    .map((message) => (
                      <article key={message.id} className={message.role}>
                        {message.content}
                      </article>
                    ))}
                </div>
                <div className="workflow-composer">
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="讨论这个步骤，或描述要生成的修改…"
                    rows={3}
                  />
                  <div>
                    <button
                      className="button subtle"
                      disabled={
                        !draft.trim() || pending || !snapshot.service.ready
                      }
                      onClick={() => void askNodeAI()}
                    >
                      询问 AI
                    </button>
                    <button
                      className="button subtle"
                      disabled={!draft.trim() || pending}
                      onClick={() => void discussNode()}
                    >
                      仅记录
                    </button>
                    <button
                      className="primary"
                      disabled={
                        !draft.trim() || pending || !snapshot.service.ready
                      }
                      onClick={() => void send()}
                    >
                      生成候选
                    </button>
                  </div>
                </div>
              </section>
            </div>
          )}
          {mode === "app" ? (
            workflowBranch && (
              <AppWorkbench
                loading={!!selected && version?.id !== selected}
                key={workflowBranch}
                branchId={workflowBranch}
                version={version?.app_mode === "app" ? version : null}
                candidate={isCandidate && version?.app_mode === "app"}
                old={isOld && version?.app_mode === "app"}
                restore={restore}
                adopt={() => adoptCandidate(version!.id)}
                refresh={load}
                generated={generated}
                tab={tab}
                research={begin}
                html={(text) => {
                  setDraft(text);
                  setMode("html");
                  setSelected(null);
                  setTab("chat");
                }}
                asr={snapshot.service.asrConfigured}
                busy={busy || pending}
                error={error || snapshot.run?.error}
                versions={snapshot.versions.filter((v) => v.app_mode === "app")}
                preview={(id) =>
                  id
                    ? preview(id)
                    : setSelected(
                        snapshot.versions.find(
                          (v) =>
                            v.app_mode === "app" &&
                            v.id === snapshot.project.current_version,
                        )?.id ?? null,
                      )
                }
              />
            )
          ) : (
            <>
              <section
                className={`chat-panel ${tab === "chat" ? "mobile-visible" : ""}`}
              >
                <div className="panel-heading">
                  <span>
                    <span className="assistant-mark">
                      <Atom size={17} />
                    </span>{" "}
                    构建助手
                  </span>
                  <span className="small-muted">与你一起，把想法变成现实</span>
                </div>
                <div className="conversation">
                  {snapshot.messages.length === 0 ? (
                    <div className="chat-welcome">
                      <span className="welcome-icon">
                        <WandSparkles size={24} />
                      </span>
                      <h2>
                        你好，创作者 <span>✳</span>
                      </h2>
                      <p>今天，想做点什么？</p>
                      <div className="assistant-intro">
                        描述你想要的网页，我会帮你构建。
                        <br />
                        你可以随时预览、修改，或回到之前的版本。
                      </div>
                      <div className="suggestion-list">
                        {examples.map((example) => (
                          <button
                            key={example.type}
                            onClick={() => {
                              setDraft(example.text);
                              input.current?.focus();
                            }}
                          >
                            <example.icon size={17} />
                            <span>{example.title}</span>
                            <ArrowUp size={14} />
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    snapshot.messages.map((message) => (
                      <div
                        className={`message ${message.role}`}
                        key={message.id}
                      >
                        {message.role === "assistant" && (
                          <div className="message-author">
                            <span className="assistant-mark">
                              <Atom size={15} />
                            </span>{" "}
                            toy <span>构建助手</span>
                          </div>
                        )}
                        <div className="message-content">{message.content}</div>
                        {message.version_id && (
                          <button
                            className={`version-card ${selected === message.version_id ? "selected" : ""}`}
                            onClick={() => {
                              preview(message.version_id!);
                              setTab("preview");
                            }}
                          >
                            <span className="version-icon">
                              <FileCode2 size={18} />
                            </span>
                            <span>
                              <strong>
                                版本{" "}
                                {
                                  snapshot.versions.find(
                                    (v) => v.id === message.version_id,
                                  )?.number
                                }
                              </strong>
                              <small>查看网页 · 已保存</small>
                            </span>
                            <ArrowRight size={15} />
                          </button>
                        )}
                      </div>
                    ))
                  )}
                  {busy && (
                    <div className="activity-card" role="status">
                      <LoaderCircle size={16} className="spin" />
                      <div>
                        <strong>{labels[snapshot.run!.status]}</strong>
                        <p>{activity || "需求已收到，正在准备。"}</p>
                      </div>
                    </div>
                  )}
                  <div ref={chatEnd} />
                </div>
                <div className="composer-area">
                  {!snapshot.service.ready && (
                    <div className="config-notice">
                      <span className="notice-dot" />
                      <span>{snapshot.service.reason}</span>
                      <button onClick={() => setHelp(true)}>了解</button>
                    </div>
                  )}
                  {!error &&
                    snapshot.run?.status === "failed" &&
                    snapshot.run.error && (
                      <div className="error-banner" role="alert">
                        {snapshot.run.error}
                      </div>
                    )}
                  {error && (
                    <div className="error-banner" role="alert">
                      <span>{error}</span>
                      <button
                        aria-label="关闭错误提示"
                        onClick={() => setError("")}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}
                  <form className="composer" onSubmit={send}>
                    <textarea
                      ref={input}
                      aria-label="描述你的网页或修改要求"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          e.key === "Enter" &&
                          !e.shiftKey &&
                          !e.nativeEvent.isComposing
                        ) {
                          e.preventDefault();
                          void send();
                        }
                      }}
                      placeholder={
                        snapshot.messages.length
                          ? "继续描述你的修改想法…"
                          : "描述你的想法，让我们开始构建…"
                      }
                      maxLength={6000}
                      rows={3}
                    />
                    <div className="composer-toolbar">
                      <span className="model-label">
                        <span className="model-dot" /> {snapshot.service.model}
                      </span>
                      {!busy && (
                        <button
                          type="button"
                          className="button subtle"
                          disabled={
                            !draft.trim() ||
                            pending ||
                            !workflowBranch ||
                            !snapshot.service.ready
                          }
                          onClick={() => begin(draft.trim())}
                        >
                          新建并检索
                        </button>
                      )}
                      {busy ? (
                        <button
                          type="button"
                          className="stop-button"
                          disabled={pending}
                          onClick={() => void stop()}
                        >
                          <Square size={12} fill="currentColor" />
                          停止
                        </button>
                      ) : (
                        <button
                          className="send-button"
                          aria-label="发送需求"
                          disabled={
                            !draft.trim() ||
                            pending ||
                            !snapshot.service.ready ||
                            !snapshot.service.dailyRemaining
                          }
                        >
                          {pending ? (
                            <LoaderCircle size={18} className="spin" />
                          ) : (
                            <ArrowUp size={20} />
                          )}
                        </button>
                      )}
                    </div>
                  </form>
                  <div className="composer-hint">
                    <span>Enter 发送 · Shift + Enter 换行</span>
                    <span>今日剩余 {snapshot.service.dailyRemaining} 次</span>
                  </div>
                </div>
              </section>
              <section
                className={`preview-panel ${tab === "preview" ? "mobile-visible" : ""}`}
              >
                <div className="preview-toolbar">
                  <div className="preview-label">
                    <Eye size={16} />
                    <strong>预览</strong>
                    {version && <span>v{version.number}</span>}
                  </div>
                  <div className="device-switch">
                    <button
                      className={device === "desktop" ? "active" : ""}
                      aria-label="桌面预览"
                      onClick={() => setDevice("desktop")}
                    >
                      <Monitor size={16} />
                    </button>
                    <button
                      className={device === "mobile" ? "active" : ""}
                      aria-label="手机预览"
                      onClick={() => setDevice("mobile")}
                    >
                      <Smartphone size={15} />
                    </button>
                  </div>
                  <button
                    className="icon-button"
                    aria-label="重新加载预览"
                    title="重新加载预览"
                    disabled={!version}
                    onClick={() => setReload((x) => x + 1)}
                  >
                    <RefreshCw size={15} />
                  </button>
                </div>
                {isOld && (
                  <div className="old-version">
                    <span>正在查看历史版本 {version?.number}</span>
                    <button
                      onClick={() =>
                        snapshot.project.current_version
                          ? preview(snapshot.project.current_version)
                          : setSelected(null)
                      }
                    >
                      回到当前
                    </button>
                    <button
                      disabled={busy || pending}
                      onClick={() => void restore()}
                    >
                      恢复这个版本
                    </button>
                  </div>
                )}
                {isCandidate && (
                  <div className="old-version">
                    <span>
                      正在查看方案候选 v{version?.number} · 尚未成为当前作品
                    </span>
                    <button onClick={() => setDrawer(true)}>返回步骤</button>
                    <button
                      disabled={pending || busy}
                      onClick={() => adoptCandidate(version!.id)}
                    >
                      采用为当前作品
                    </button>
                  </div>
                )}
                <div
                  className={`preview-canvas ${version ? "has-page" : ""} ${device === "mobile" ? "phone" : ""}`}
                >
                  {version ? (
                    <iframe
                      key={`${version.id}-${reload}`}
                      title="生成网页预览"
                      srcDoc={version.html}
                      sandbox="allow-scripts"
                      referrerPolicy="no-referrer"
                    />
                  ) : selected ? (
                    <div className="preview-loading">
                      <LoaderCircle className="spin" />
                      正在加载版本…
                    </div>
                  ) : (
                    <div className="empty-preview">
                      <div className="canvas-grid" />
                      <div className="empty-art">
                        <div className="floating-chip chip-code">
                          <Code2 size={18} />
                        </div>
                        <div className="mini-browser">
                          <div className="mini-top">
                            <span />
                            <span />
                            <span />
                          </div>
                          <div className="mini-content">
                            <span className="mini-tag" />
                            <div className="mini-heading" />
                            <div className="mini-heading short" />
                            <div className="mini-lines" />
                            <div className="mini-cta" />
                            <div className="mini-visual">
                              <Atom size={58} strokeWidth={1} />
                            </div>
                          </div>
                        </div>
                        <div className="floating-chip chip-spark">
                          <Sparkles size={18} />
                        </div>
                        <div className="floating-label">
                          <span /> 想法正在等待发芽
                        </div>
                      </div>
                      <div className="empty-copy">
                        <span className="eyebrow">
                          A LITTLE IDEA. A NEW BEGINNING.
                        </span>
                        <h1>
                          你的下一个作品，
                          <br />
                          <span>从一句话开始。</span>
                        </h1>
                        <p>
                          在左侧描述你的想法，
                          <br />
                          它会在这里，慢慢成为现实。
                        </p>
                      </div>
                      <div className="preview-promises">
                        <span>
                          <Check size={13} /> 即时预览
                        </span>
                        <span>
                          <Check size={13} /> 随时修改
                        </span>
                        <span>
                          <Check size={13} /> 自由下载
                        </span>
                      </div>
                    </div>
                  )}
                </div>
                <div className="preview-footer">
                  <span>
                    <ShieldCheck size={12} /> 独立预览空间
                  </span>
                  <span>
                    {version
                      ? "已检查格式 · 效果请预览确认"
                      : "每一个好想法，都值得被看见。"}
                  </span>
                </div>
              </section>
            </>
          )}
        </main>
      </div>
      {history && (
        <div className="modal-backdrop" onClick={() => setHistory(false)}>
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="版本历史"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-heading">
              <div>
                <span className="eyebrow">YOUR CREATIVE JOURNEY</span>
                <h2>每一步，都有迹可循</h2>
              </div>
              <button
                className="icon-button"
                aria-label="关闭版本历史"
                onClick={() => setHistory(false)}
              >
                <X size={20} />
              </button>
            </div>
            <p className="muted">
              查看任何一个版本，或将它恢复为新的当前版本。
            </p>
            <div className="history-list">
              {snapshot.versions.length === 0 ? (
                <div className="history-empty">
                  <History size={32} />
                  <p>还没有版本，生成第一个网页后会保存在这里。</p>
                </div>
              ) : (
                snapshot.versions.map((v) => (
                  <button
                    key={v.id}
                    onClick={() => {
                      preview(v.id);
                      setHistory(false);
                      setTab("preview");
                    }}
                  >
                    <span className="history-number">
                      {String(v.number).padStart(2, "0")}
                    </span>
                    <span>
                      <strong>
                        版本 {v.number}{" "}
                        <em>{v.app_mode === "app" ? "应用" : "网页"}</em>
                        {v.id === snapshot.project.current_version && (
                          <em>当前</em>
                        )}
                      </strong>
                      <p>{v.summary}</p>
                      <small>{relativeDate(v.created_at)}</small>
                    </span>
                    <ChevronRight size={17} />
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      )}
      {help && (
        <div className="modal-backdrop" onClick={() => setHelp(false)}>
          <section
            className="modal help-modal"
            role="dialog"
            aria-modal="true"
            aria-label="使用指南"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-heading">
              <h2>从第一句话开始</h2>
              <button
                className="icon-button"
                aria-label="关闭使用指南"
                onClick={() => setHelp(false)}
              >
                <X size={20} />
              </button>
            </div>
            <ol>
              <li>
                <strong>说清楚用途与风格</strong>
                <p>例如：为咖啡店做一个暖色介绍页，包含品牌故事和特色产品。</p>
              </li>
              <li>
                <strong>看见结果，再继续修改</strong>
                <p>
                  例如：把背景改成米白色，保持其他内容不变。运行时请先等待或停止。
                </p>
              </li>
              <li>
                <strong>保留喜欢的每个版本</strong>
                <p>在历史中找回旧版本，下载网页后可以带走你的成果。</p>
              </li>
            </ol>
            <div className="help-note">
              应用工作台可跟踪职位与准备任务。展示网页支持单页。图片用占位图形，不提供登录、支付或真实表单提交。邀请码是你找回作品的凭证，请妥善保管。
            </div>
            {!snapshot.service.ready && (
              <div className="help-note setup-note">
                <strong>管理员连接提示</strong>
                <p>
                  在服务端 .env 中配置 MODEL_API_KEY 和
                  MONTHLY_TOKEN_BUDGET，再重启服务。已预设 DeepSeek 接口与
                  deepseek-flash 模型。请勿将密钥输入对话。
                </p>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
