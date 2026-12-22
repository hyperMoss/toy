import { useState } from "react";
import { buildRuleExamples, type AutomationRule } from "../../shared/appModel";
export function RuleConfirmCard({
  rule,
  statuses,
  confirm,
  cancel,
}: {
  rule: AutomationRule;
  statuses: string[];
  confirm: (toStatus: string, title: string, generate: boolean) => void;
  cancel: () => void;
}) {
  const [status, set] = useState(rule.trigger.toStatus),
    [title, edit] = useState(rule.action.titleTemplate);
  const examples = buildRuleExamples(
    { ...rule, trigger: { ...rule.trigger, toStatus: status } },
    statuses,
  );
  return (
    <div className="sheet">
      <strong>
        任意职位进入「{status}
        」时，为它新增一条准备任务。已有未完成任务时不重复创建。
      </strong>
      <label>
        目标状态
        <select value={status} onChange={(e) => set(e.target.value)}>
          {statuses.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label>
        任务标题模板
        <input
          maxLength={300}
          value={title}
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <p>会触发示例 · {examples.triggerExample}</p>
      <p>不会触发示例 · {examples.nonTriggerExample}</p>
      <p>此规则仅对确认后的状态变动生效，不回溯修改已有记录。</p>
      <button
        disabled={!title.trim()}
        onClick={() => confirm(status, title, false)}
      >
        确认规则
      </button>
      <button
        className="accent"
        disabled={!title.trim()}
        onClick={() => confirm(status, title, true)}
      >
        确认并生成候选应用
      </button>
      <button onClick={cancel}>取消</button>
    </div>
  );
}
