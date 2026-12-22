import { isGameRequest } from "../shared/gameIntent.js";
import { z } from "zod";
import {
  viewModeSchema,
  createRuleFromAction,
  createDefaultJobTrackerDefinition,
  businessActionSchema,
  automationRuleSchema,
} from "../shared/appModel.js";
import type { Config } from "./config.js";
const key = z.string().trim().min(1).max(200);
export const jevRequestSchema = z
  .object({
    text: z.string().trim().min(1).max(4000),
    mode: z.enum(["view", "reference", "intent"]).optional(),
    branchId: key.optional(),
    viewMode: viewModeSchema.optional(),
    selectedRecordId: key.optional(),
    selectedStatus: key.optional(),
    utteranceId: key.optional(),
    requestKey: key.optional(),
  })
  .strict();
export type JevRequest = z.infer<typeof jevRequestSchema>;
const choice = z.enum([
  "kanban",
  "table",
  "showcase_html",
  "interactive_html",
  "no_match",
  "create_rule",
  "try_once",
  "undo_draft",
  "undo_action",
  "layout_change",
  "clarify",
  "status",
  "record",
]);
export const jevResponseSchema = z
  .object({
    selectedId: choice,
    source: z.enum(["direct_selection", "local_bounded", "remote"]),
    options: z.array(z.string()),
    ambiguous: z.boolean().optional(),
    clarifyQuestion: key.optional(),
    targetStatus: key.optional(),
    recordId: key.optional(),
    viewportScope: z.enum(["mobile", "desktop", "both"]).optional(),
    targetView: viewModeSchema.optional(),
    preserveRules: z.boolean().optional(),
    pendingRule: automationRuleSchema.optional(),
    triggerExample: z.string().optional(),
    nonTriggerExample: z.string().optional(),
  })
  .strict();
export type JevDecision = z.infer<typeof jevResponseSchema>;
type Choice = JevDecision["selectedId"];
type Context = {
  hasPendingRule?: boolean;
  beforeRemote?: () => (ok: boolean) => void;
  lastAction?: z.infer<typeof businessActionSchema>;
  statuses?: string[];
  recordTitle?: string;
  recordStatus?: string;
};
export async function decideWithJev(
  req: JevRequest,
  ctx: Context = {},
  config?: Config,
): Promise<JevDecision> {
  const { text, selectedStatus, selectedRecordId } = req;
  const statuses = ctx.statuses || createDefaultJobTrackerDefinition().statuses;
  const last = ctx.lastAction;
  const correction = /(?:改成|不对[，, ]*是|不是.+[，,]是)(.+)/.exec(text)?.[1];
  const explicit = statuses.find((s) =>
    (correction || text).toLowerCase().includes(s.toLowerCase()),
  );
  const target = explicit || selectedStatus || last?.new_value;
  const local = (
    selectedId: Choice,
    options: string[] = [],
    extra: Partial<JevDecision> = {},
  ): JevDecision => ({
    selectedId,
    source: "local_bounded",
    options,
    ...extra,
  });
  const reference = () => {
    if (selectedStatus && !selectedRecordId)
      return local("status", [], {
        targetStatus: selectedStatus,
        source: "direct_selection",
      });
    if (
      selectedRecordId &&
      last?.record_id === selectedRecordId &&
      !selectedStatus
    )
      return local("record", [], {
        recordId: selectedRecordId,
        targetStatus: last.new_value,
        source: "direct_selection",
      });
    if (selectedRecordId) {
      const status = selectedStatus || ctx.recordStatus || "当前";
      return local("clarify", ["record", "status"], {
        ambiguous: true,
        recordId: selectedRecordId,
        targetStatus: status,
        clarifyQuestion: `你是指「${ctx.recordTitle || "所选职位"}」这一条职位，还是整个「${status}」列？`,
      });
    }
    return last
      ? local("status", [], {
          targetStatus: last.new_value,
          recordId: last.record_id,
        })
      : local("clarify", ["选择状态", "示范操作"], {
          ambiguous: true,
          clarifyQuestion: "请先移动一条职位，或手动选择目标状态。",
        });
  };
  const game = (!req.mode || req.mode === "view") && isGameRequest(text);
  const views = ["kanban", "table"];
  const layoutWords = /列表|表格|看板/;
  const negative = /不要|不想|别|不用|不需要|不是/;
  if (!game && layoutWords.test(text) && negative.test(text))
    return local("no_match", views);
  const command = text.replace(/[。！!，, ]+$/, "");
  if (
    /^(取消规则|撤销草稿|取消草稿|撤销规则)$/.test(command) ||
    (ctx.hasPendingRule &&
      /^(取消|算了|不要加规则|别建规则|撤销|撤回)$/.test(command))
  )
    return local("undo_draft");
  if (/^(撤销|撤回|刚才不算|退回上一步|还原|撤销最近操作)$/.test(command))
    return local("undo_action");
  if (/^(先)?别保存(规则)?$/.test(command)) return local("try_once");
  if (
    (!game &&
      negative.test(text) &&
      !(text.startsWith("不是") && correction && explicit)) ||
    /取消|算了/.test(text)
  )
    return local("no_match", ["示范操作", "选择状态"]);
  const tracking =
    /简历|岗位|职位|投到哪|哪一步|进展|面试|求职|投递|应聘|申请|跟踪|追踪|状态|进度|清单|管理|看板|表格|列表/;
  const layout =
    /(列表|表格|看板)/.test(text) &&
    /(手机|桌面|电脑|换成|切回|切换|改成|规则保留)/.test(text);
  const recurring = /以后|每次|今后|自动|凡是/.test(text);
  const once = /这次|先试|别保存|只试|仅一次/.test(text);

  const view =
    game ||
    req.mode === "view" ||
    (!req.mode &&
      !layout &&
      !recurring &&
      !once &&
      !correction &&
      (tracking.test(text) || /咖啡|作品集|展示|落地页|官网/.test(text)));
  if (
    req.mode === "reference" ||
    (!view &&
      !layout &&
      !recurring &&
      !once &&
      !correction &&
      /这里|刚才那个|刚才那样|改这个/.test(text))
  )
    return reference();
  if (!view && once) return local("try_once");
  if (!view && layout)
    return local("layout_change", [], {
      targetView: (correction && layoutWords.test(correction)
        ? correction
        : text
      ).includes("看板")
        ? "kanban"
        : "table",
      viewportScope: /手机|移动/.test(text)
        ? "mobile"
        : /桌面|电脑/.test(text)
          ? "desktop"
          : "both",
      preserveRules: true,
    });
  if (
    !view &&
    recurring &&
    !/这里|那样|这样|刚才|进到|进入|移到|状态|任务|提醒|加一条/.test(text) &&
    !explicit
  )
    return local("no_match", ["示范操作", "选择状态"]);
  if (!view && (recurring || correction)) {
    if (
      !target ||
      (correction && !explicit) ||
      (!explicit &&
        selectedRecordId &&
        selectedRecordId !== last?.record_id &&
        !selectedStatus)
    )
      return reference();
    const proposal = createRuleFromAction(
      {
        record_title: ctx.recordTitle || last?.record_title || "星野工作室",
        old_value: last?.old_value || "",
        new_value: target,
      },
      { statuses },
    );
    return local("create_rule", ["确认", "取消"], {
      targetStatus: target,
      pendingRule: proposal.rule,
      triggerExample: proposal.triggerExample,
      nonTriggerExample: proposal.nonTriggerExample,
    });
  }
  const options = ["kanban", "table", "showcase_html"];

  const candidates: Choice[] = ["no_match"];
  if (view) {
    if (game) candidates.unshift("interactive_html");
    else if (/表格|列表|清单/.test(text)) candidates.unshift("table", "kanban");
    else if (/咖啡|作品集|展示|落地页|官网/.test(text))
      candidates.unshift("showcase_html");
    else if (tracking.test(text)) candidates.unshift("kanban", "table");
  }
  if (
    candidates.length > 1 &&
    config?.jevBaseUrl &&
    config.jevApiKey &&
    config.jevModel
  ) {
    const finish = ctx.beforeRemote?.();
    let ok = false;
    try {
      const base = new URL(config.jevBaseUrl);
      const typesafe = base.hostname === "api.typesafe.ai";
      if (
        typesafe &&
        !/^https:\/\/api\.typesafe\.ai(\/v1)?$/.test(config.jevBaseUrl)
      )
        throw Error("Invalid TypeSafe endpoint");
      const labels: Partial<Record<Choice, string>> = {
        kanban: "按状态分列跟踪求职进度",
        table: "用清单、列表或表格跟踪职位",
        interactive_html: "可实际操作的网页游戏或交互网页",
        showcase_html: "展示网页、作品集或落地页",
        no_match: "不符合其余选项",
      };
      const response = await fetch(
        typesafe
          ? "https://api.typesafe.ai/v1/systemone"
          : config.jevBaseUrl + "/chat/completions",
        {
          // workerd accepts manual or follow. Reject redirects via response.ok below.
          redirect: "manual",
          method: "POST",
          headers: {
            Authorization: "Bearer " + config.jevApiKey,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(config.jevTimeout),
          body: JSON.stringify(
            typesafe
              ? {
                  model: config.jevModel,
                  state: text,
                  questions: {
                    view: {
                      type: "choice",
                      instructions: "选择用户需要的视图。",
                      criteria: Object.fromEntries(
                        candidates.map((k) => [k, labels[k]]),
                      ),
                    },
                  },
                }
              : {
                  model: config.jevModel,
                  messages: [
                    {
                      role: "system",
                      content:
                        '只从 candidates 中选一项，返回 {"selectedId":"..."}',
                    },
                    {
                      role: "user",
                      content: JSON.stringify({ text, candidates }),
                    },
                  ],
                },
          ),
        },
      );
      if (response.ok) {
        const body = await response.json();
        const { selectedId } = z
          .object({ selectedId: choice.refine((v) => candidates.includes(v)) })
          .strict()
          .parse(
            typesafe
              ? {
                  selectedId: z
                    .object({ type: z.literal("choice"), choice: z.string() })
                    .parse(body.answers.view).choice,
                }
              : JSON.parse(body.choices[0].message.content),
          );
        ok = true;
        if (game && selectedId === "no_match")
          return local("interactive_html", ["interactive_html"]);
        return {
          ...local(selectedId, candidates.slice(0, -1)),
          source: "remote",
        };
      }
    } catch {
      /* Timeout and invalid choices use the same bounded local fallback. */
    } finally {
      finish?.(ok);
    }
  }
  return local(
    candidates[0],
    candidates.length === 1 ? options : candidates.slice(0, -1),
  );
}
