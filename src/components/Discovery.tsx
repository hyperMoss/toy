import { useState, useRef, useEffect } from "react";
import {
  brief,
  gridMarker,
  topics,
  topicFor,
  plansFor,
  signals,
  type Research,
  type Plan,
} from "../../shared/discovery";
import { api } from "../App";

export function research(text: string, branchId: string) {
  const topic = topicFor(text);
  return api<Research>("/jev/research", {
    method: "POST",
    body: JSON.stringify({
      branchId,
      topic,
      tags: signals.filter((s) => text.includes(s)),
    }),
  }).catch(() => ({ plans: plansFor(topic), sources: [], remote: false }));
}
export function Discovery({
  text,
  branchId,
  initial,
  cancel,
  confirm,
}: {
  text: string;
  branchId: string;
  initial: Promise<Research>;
  cancel: () => void;
  confirm: (prompt: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [job, start] = useState(initial);
  const [data, set] = useState<Research>();
  const [local, accept] = useState(false);
  const [step, go] = useState(0);
  const [plan, pick] = useState<Plan>();
  const [action, setAction] = useState("");
  const [feature, setFeature] = useState("");
  const [style, setStyle] = useState("沿用原需求的风格");
  const [accelerated, accelerate] = useState(true);
  const [notes, edit] = useState("");
  const [original, revise] = useState(text);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let active = true;
    job.then((r) => {
      if (active) set(r);
    });
    return () => {
      active = false;
    };
  }, [job]);
  const offered =
    plan?.title === "滑动方阵" &&
    plan.actions.includes(action) &&
    plan.features.includes(feature) &&
    !notes.trim();
  const prompt = plan
    ? brief(original, plan, action, feature, style, notes) +
      (offered && accelerated ? "\n" + gridMarker : "")
    : "";
  return (
    <dialog ref={dialog} className="modal discovery" onCancel={cancel}>
      <div className="modal-heading">
        <small>
          新建 · {topics[topicFor(text)][0]} · {step + 1} / 4
        </small>
        <button onClick={cancel}>取消搭建</button>
      </div>
      <h2>
        {["选择方向", "确认核心交互", "功能与风格", "核对生成需求"][step]}
      </h2>
      {step === 0 && (
        <>
          <p>{text}</p>
          {!data ? (
            <p role="status">正在检索公开资料，随后由 Jev 筛选方向…</p>
          ) : (
            <>
              {data.sources.length > 0 ? (
                <div>
                  维基百科 · 参考资料
                  {data.sources.map((s) => (
                    <a
                      key={s.url}
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {s.title} ↗
                      {s.features?.length ? " · " + s.features.join("、") : ""}
                    </a>
                  ))}
                </div>
              ) : (
                <p role="alert">未取得可信资料，可能是网络或额度限制。</p>
              )}
              {!data.remote && !local ? (
                <>
                  <p>
                    {data.sources.length
                      ? "Jev 未配置或筛选失败。"
                      : "尚未调用 Jev。"}
                  </p>
                  <button
                    onClick={() => {
                      set(undefined);
                      start(research(text, branchId));
                    }}
                  >
                    重试检索
                  </button>
                  <button onClick={() => accept(true)}>使用本地方案</button>
                </>
              ) : (
                <>
                  <p>
                    {data.remote
                      ? "Jev 从本地原创方案中推荐首项，理由由本地提供。"
                      : "本地原创方案 · 未经 Jev 筛选"}
                  </p>
                  {data.plans.map((p, i) => (
                    <button
                      className="direction"
                      key={p.id}
                      aria-pressed={p.id === plan?.id}
                      onClick={() => {
                        if (plan?.id !== p.id) {
                          pick(p);
                          setAction(p.actions[0]);
                          setFeature(p.features[0]);
                        }
                        go(1);
                      }}
                    >
                      <strong>
                        {p.title}
                        {!i && data.remote ? " · Jev 推荐" : ""}
                      </strong>
                      {p.why}
                    </button>
                  ))}
                  <button
                    onClick={() => {
                      pick({
                        id: "custom",
                        title: "自定义方向",
                        why: "按原始需求和下方输入搭建",
                        actions: [],
                        features: [],
                      });
                      setAction("");
                      setFeature("");
                      go(1);
                    }}
                  >
                    自行定义方案
                  </button>
                </>
              )}
            </>
          )}
        </>
      )}
      {step > 0 && plan && (
        <>
          {step < 3 && (
            <p>
              {plan.title} · {plan.why}
            </p>
          )}
          {step === 1 &&
            plan.actions.map((a) => (
              <button
                key={a}
                aria-pressed={a === action}
                onClick={() => setAction(a)}
              >
                {a}
              </button>
            ))}
          {step === 1 && (
            <textarea
              aria-label="自定义核心交互"
              placeholder="描述如何操作"
              maxLength={350}
              value={action}
              onChange={(e) => setAction(e.target.value)}
            />
          )}
          {step === 2 && (
            <>
              {plan.features.map((f) => (
                <button
                  key={f}
                  aria-pressed={feature === f}
                  onClick={() => setFeature(f)}
                >
                  {f}
                </button>
              ))}
              <textarea
                aria-label="自定义功能目标"
                placeholder="描述要实现的功能"
                maxLength={350}
                value={feature}
                onChange={(e) => setFeature(e.target.value)}
              />
              <p>视觉风格</p>
              {["沿用原需求的风格", "清新明亮", "深色霓虹", "纸张与暖色"].map(
                (s) => (
                  <button
                    key={s}
                    aria-pressed={style === s}
                    onClick={() => setStyle(s)}
                  >
                    {s}
                  </button>
                ),
              )}
              <textarea
                aria-label="补充要求"
                placeholder="补充或改写规则、交互和风格（优先采用）"
                maxLength={1000}
                value={notes}
                onChange={(e) => edit(e.target.value)}
              />
            </>
          )}
          {step === 3 && (
            <>
              <textarea
                aria-label="编辑原需求"
                value={original}
                onChange={(e) => revise(e.target.value)}
              />
              <p style={{ whiteSpace: "pre-wrap" }}>
                {prompt.slice(prompt.indexOf("方案："))}
              </p>
              <p>
                {offered && (
                  <label>
                    <input
                      type="checkbox"
                      checked={accelerated}
                      onChange={(e) => accelerate(e.target.checked)}
                    />{" "}
                    使用快速方阵引擎
                  </label>
                )}
                {offered && accelerated
                  ? "本地实现所选棋盘、目标与操作，模型设计名称、出块节奏、奖励规则及色相。其他定制请用完整生成。"
                  : "生成模型将按以上选择编写完整离线网页。"}
                {prompt.length > 6000 ? "请缩短至 6000 字以内。" : ""}
              </p>
            </>
          )}
          <footer>
            <button onClick={() => go(step - 1)}>上一步</button>
            {step < 3 ? (
              <button
                className="primary"
                disabled={!action.trim() || (step === 2 && !feature.trim())}
                onClick={() => go(step + 1)}
              >
                下一步
              </button>
            ) : (
              <button
                className="primary"
                disabled={!original.trim() || prompt.length > 6000}
                onClick={() => confirm(prompt)}
              >
                确认并生成
              </button>
            )}
          </footer>
        </>
      )}
    </dialog>
  );
}
