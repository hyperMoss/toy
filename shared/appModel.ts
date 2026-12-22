import { z } from "zod";
const str = z.string().trim().min(1).max(200);
export const viewModeSchema = z.enum(["kanban", "table"]);
export type ViewMode = z.infer<typeof viewModeSchema>;
const color = z.string().regex(/^#[0-9a-fA-F]{3,8}$/);
export const appThemeSchema = z
  .object({ accent: color, surface: color, cardBg: color })
  .strict();
export type AppTheme = z.infer<typeof appThemeSchema>;
export const automationRuleSchema = z
  .object({
    id: str,
    name: str,
    enabled: z.boolean(),
    effectiveFrom: z.string().datetime(),
    trigger: z
      .object({
        type: z.literal("status_enter"),
        field: z.literal("status"),
        toStatus: str,
        fromStatus: str.optional(),
      })
      .strict(),
    condition: z
      .object({ type: z.literal("no_open_task_with_kind"), taskKind: str })
      .strict(),
    action: z
      .object({
        type: z.literal("create_task"),
        taskKind: str,
        titleTemplate: z.string().max(300),
      })
      .strict(),
    sourceExample: z
      .object({ recordTitle: str, fromStatus: str.optional(), toStatus: str })
      .strict()
      .optional(),
  })
  .strict();
export type AutomationRule = z.infer<typeof automationRuleSchema>;
export const appDefinitionSchema = z
  .object({
    kind: z.literal("record_tracker"),
    name: str,
    entityLabel: str,
    statusField: z.literal("status"),
    statuses: z.array(str).min(2).max(30),
    views: z
      .object({ desktop: viewModeSchema, mobile: viewModeSchema })
      .strict(),
    availableViews: z.array(viewModeSchema).min(1),
    rules: z.array(automationRuleSchema).max(40),
    theme: appThemeSchema.optional(),
  })
  .strict()
  .refine(
    (d) =>
      new Set(d.rules.map((r) => r.id)).size === d.rules.length &&
      new Set(d.statuses).size === d.statuses.length &&
      Object.values(d.views).every((v) => d.availableViews.includes(v)),
  );
export type AppDefinition = z.infer<typeof appDefinitionSchema>;
const row = { id: str, project_id: str, created_at: str, updated_at: str };
export const appRecordSchema = z.object({
  ...row,
  title: str,
  company: z.string(),
  role: z.string(),
  notes: z.string(),
  status: str,
  is_sample: z.boolean(),
});
export type AppRecord = z.infer<typeof appRecordSchema>;
export const appTaskSchema = z.object({
  ...row,
  record_id: str,
  rule_id: str.nullable(),
  task_kind: str,
  title: z.string().min(1),
  completed: z.boolean(),
});
export type AppTask = z.infer<typeof appTaskSchema>;
export const businessActionSchema = z.object({
  id: str,
  project_id: str,
  branch_id: str.nullable(),
  record_id: str,
  record_title: str,
  field: z.literal("status"),
  old_value: str,
  new_value: str,
  view_mode: viewModeSchema,
  created_task_ids: z.array(str),
  is_draft_trial: z.boolean(),
  reverted: z.boolean(),
  created_at: str,
});
export type BusinessAction = z.infer<typeof businessActionSchema>;
export const verificationCheckSchema = z.object({
  id: str,
  ruleId: str.optional(),
  passed: z.boolean(),
  detail: str,
});
export type VerificationCheck = z.infer<typeof verificationCheckSchema>;
export const verificationReportSchema = z.object({
  ranAt: str,
  passed: z.boolean(),
  checks: z.array(verificationCheckSchema),
});
export type VerificationReport = z.infer<typeof verificationReportSchema>;
export function createDefaultJobTrackerDefinition(): AppDefinition {
  return {
    kind: "record_tracker",
    name: "求职进度管理",
    entityLabel: "职位",
    statusField: "status",
    statuses: ["待投递", "已投递", "面试", "Offer", "已结束"],
    views: { desktop: "kanban", mobile: "kanban" },
    availableViews: ["kanban", "table"],
    rules: [],
  };
}
export function createDefaultSampleRecords(): AppRecord[] {
  return ["星野工作室", "青禾数据", "北极星科技", "明月交互"].map(
    (company, i) => ({
      id: "sample-" + i,
      project_id: "sample",
      title: company,
      company,
      role: ["设计师", "数据分析师", "工程师", "产品经理"][i],
      status: ["已投递", "待投递", "已投递", "Offer"][i],
      notes: "示例",
      is_sample: true,
      created_at: "1970-01-01T00:00:00.000Z",
      updated_at: "1970-01-01T00:00:00.000Z",
    }),
  );
}
export function buildRuleExamples(rule: AutomationRule, statuses: string[]) {
  const target = rule.trigger.toStatus;
  return {
    triggerExample:
      (rule.sourceExample?.recordTitle || "星野工作室") +
      "进入「" +
      target +
      "」且没有未完成的同类任务时，创建一条任务。",
    nonTriggerExample:
      "北极星科技进入「" +
      (statuses.find((s) => s !== target) || "其他状态") +
      "」或已有未完成的同类任务时，不创建任务。",
  };
}
export function createRuleFromAction(
  action: Pick<BusinessAction, "record_title" | "old_value" | "new_value">,
  opts: {
    id?: string;
    name?: string;
    taskKind?: string;
    titleTemplate?: string;
    effectiveFrom?: string;
    statuses?: string[];
  } = {},
) {
  const taskKind = opts.taskKind || "interview_prep";
  const rule: AutomationRule = {
    id: opts.id || crypto.randomUUID(),
    name: opts.name || "进入" + action.new_value + "时创建准备任务",
    enabled: true,
    trigger: {
      type: "status_enter",
      field: "status",
      toStatus: action.new_value,
    },
    condition: { type: "no_open_task_with_kind", taskKind },
    action: {
      type: "create_task",
      taskKind,
      titleTemplate: opts.titleTemplate || "准备{{record.title}}的面试",
    },
    effectiveFrom: opts.effectiveFrom || new Date().toISOString(),
    sourceExample: {
      recordTitle: action.record_title,
      fromStatus: action.old_value || undefined,
      toStatus: action.new_value,
    },
  };
  return {
    rule,
    ...buildRuleExamples(
      rule,
      opts.statuses || createDefaultJobTrackerDefinition().statuses,
    ),
  };
}
// Keep this function self-contained. Its compiled source also runs in the offline bundle.
export function evaluateRulesOnStatusChange({
  rules,
  record,
  oldStatus,
  newStatus,
  existingTasks,
  nowIso,
  idFactory,
}: {
  rules: AutomationRule[];
  record: AppRecord;
  oldStatus: string;
  newStatus: string;
  existingTasks: AppTask[];
  nowIso: string;
  idFactory: () => string;
  viewMode?: ViewMode;
}): AppTask[] {
  const tasks: AppTask[] = [];
  for (const r of rules) {
    if (
      !r.enabled ||
      Date.parse(r.effectiveFrom) > Date.parse(nowIso) ||
      oldStatus === newStatus ||
      r.trigger.toStatus !== newStatus ||
      (r.trigger.fromStatus && r.trigger.fromStatus !== oldStatus)
    )
      continue;
    if (
      [...existingTasks, ...tasks].some(
        (t) =>
          !t.completed &&
          t.record_id === record.id &&
          t.task_kind === r.condition.taskKind,
      )
    )
      continue;
    const title =
      r.action.titleTemplate
        .replace(/{{record\.(title|company)}}/g, (_, key) =>
          key === "company" ? record.company || record.title : record.title,
        )
        .trim() || record.title + " 待办";
    tasks.push({
      id: idFactory(),
      project_id: record.project_id,
      record_id: record.id,
      rule_id: r.id,
      task_kind: r.action.taskKind,
      title,
      completed: false,
      created_at: nowIso,
      updated_at: nowIso,
    });
  }
  return tasks;
}
export function verifyAppDefinition(d: AppDefinition): VerificationReport {
  const ranAt = new Date().toISOString(),
    checks: VerificationCheck[] = [];
  const enabled = d.rules.filter((r) => r.enabled);
  for (const rule of enabled.length ? enabled : [undefined]) {
    const target = rule?.trigger.toStatus || d.statuses[1],
      old = rule?.trigger.fromStatus || d.statuses.find((s) => s !== target)!;
    const record = { ...createDefaultSampleRecords()[0], status: old };
    const run = (
      newStatus: string,
      existingTasks: AppTask[] = [],
      viewMode: ViewMode = "kanban",
      oldStatus = old,
    ) =>
      evaluateRulesOnStatusChange({
        rules: rule ? [rule] : [],
        record,
        oldStatus,
        newStatus,
        existingTasks,
        nowIso: ranAt,
        idFactory: () => "fixture",
        viewMode,
      });
    const a = run(target),
      b = run(target, [], "table"),
      other = d.statuses.find((s) => s !== target && s !== old) || old;
    function check(id: string, passed: boolean, detail: string) {
      checks.push({ id, ruleId: rule?.id, passed, detail });
    }
    check(
      rule ? "enter_target_creates_one" : "baseline_transition",
      d.statuses.includes(target) &&
        d.statuses.includes(old) &&
        old !== target &&
        (rule
          ? a.length === 1 && a[0].record_id === record.id
          : a.length === 0),
      old + " → " + target + "，任务 " + a.length,
    );
    check(
      "other_status_creates_zero",
      run(other, [], "table", other === old ? target : old).length === 0,
      other,
    );
    check(
      "existing_open_task_creates_zero",
      run(target, a).length === 0,
      "已有任务时重试",
    );
    check(
      "cross_view_consistency",
      JSON.stringify(a.map((t) => t.title)) ===
        JSON.stringify(b.map((t) => t.title)),
      "看板与列表任务对比",
    );
  }
  return { ranAt, checks, passed: checks.every((c) => c.passed) };
}
const safe = (v: unknown) => JSON.stringify(v).replaceAll("<", "\\u003c");
export function renderAppBundleHtml(
  definition: AppDefinition,
  sampleRecords: AppRecord[],
  sampleTasks: AppTask[] = [],
) {
  const d = appDefinitionSchema.parse(definition);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>离线本地演示版</title><style>body{font:15px system-ui;padding:3%;background:${d.theme?.surface || "#eff4fa"};color:#203345}main{display:flex;overflow:auto;gap:16px}section{flex:1;min-width:190px}article,tr{background:${d.theme?.cardBg || "#fff"}}article,td{padding:15px;border-radius:12px;margin-bottom:12px}button{padding:7px;margin:4px;border:0;border-radius:6px;background:${d.theme?.accent || "#305c79"};color:white;cursor:pointer}table{width:100%}</style></head><body>离线本地演示版 · 刷新后重置<h1></h1><nav></nav><main></main><script type="application/json" id="toy-app-definition">${safe(d)}</script><script>
const evaluate=${evaluateRulesOnStatusChange.toString()};
const d=JSON.parse(document.getElementById('toy-app-definition').textContent), records=${safe(sampleRecords)}, tasks=${safe(sampleTasks)};
let view=innerWidth<720?d.views.mobile:d.views.desktop, sequence=0;
function add(p,tag,text=''){const e=document.createElement(tag);e.textContent=text;p.append(e);return e}
function button(p,t,fn){add(p,'button',t).addEventListener('click',()=>{fn();draw()})}
document.querySelector('h1').textContent=d.name;
for(const v of d.availableViews)button(document.querySelector('nav'),v==='table'?'列表':'看板',()=>view=v)
function draw(){
 const main=document.querySelector('main');main.replaceChildren();
 const table=view==='table'?add(main,'table'):null;
 for(const s of d.statuses){
 const col=table||add(main,'section');if(!table)add(col,'h3',s);
 for(const r of records.filter(r=>r.status===s)){
 const row=add(col,table?'tr':'article'),cell=table?'td':'div';
 add(row,cell,r.title+' · '+r.role+' · '+s);
 const controls=add(row,cell);
 for(const next of d.statuses)if(next!==s)button(controls,next,()=>{
 tasks.push(...evaluate({rules:d.rules,record:r,oldStatus:s,newStatus:next,existingTasks:tasks,nowIso:new Date().toISOString(),idFactory:()=>String(++sequence)}));r.status=next});
 const list=add(row,cell);for(const t of tasks.filter(t=>t.record_id===r.id))button(list,(t.completed?'✓ ':'○ ')+t.title,()=>t.completed=!t.completed)
 }}}
draw()</script></body></html>`;
}
export function verifyGeneratedAppHtml(
  html: string,
  definition: AppDefinition,
) {
  try {
    const json = html.match(
      /<script type="application\/json" id="toy-app-definition">([\s\S]*?)<\/script>/,
    )?.[1];
    if (
      !/<!doctype html>/i.test(html) ||
      !/<html[ >]/.test(html) ||
      !/<body>/.test(html) ||
      !json ||
      !/<main><\/main>/.test(html) ||
      !html.includes("addEventListener") ||
      !html.includes("</body>")
    )
      throw Error();
    const embedded = appDefinitionSchema.parse(JSON.parse(json));
    if (
      JSON.stringify(embedded) !==
      JSON.stringify(appDefinitionSchema.parse(definition))
    )
      throw Error();
    return { ok: true };
  } catch {
    return { ok: false, reason: "应用结构或内嵌定义不匹配" };
  }
}
