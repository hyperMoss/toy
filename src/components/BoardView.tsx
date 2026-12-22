import type { AppRecord, AppTask } from "../../shared/appModel";
export type Props = {
  records: AppRecord[];
  tasks: AppTask[];
  statuses: string[];
  selected?: string;
  status?: string;
  select: (status: string, id?: string) => void;
  move: (r: AppRecord, s: string) => void;
  toggle: (t: AppTask) => void;
  disabled: boolean;
};
export function Task({
  task,
  toggle,
  disabled,
}: Pick<Props, "toggle" | "disabled"> & { task: AppTask }) {
  return (
    <label className="task">
      <input
        type="checkbox"
        disabled={disabled}
        checked={task.completed}
        onChange={() => toggle(task)}
      />
      {task.title}
      {task.rule_id && <small>规则自动创建</small>}
    </label>
  );
}
export function Job({ r, p }: { r: AppRecord; p: Props }) {
  return (
    <article
      aria-label={r.title}
      className={p.selected === r.id ? "chosen" : ""}
      onClick={() => p.select(r.status, r.id)}
    >
      <button onClick={() => p.select(r.status, r.id)}>
        <strong>{r.title}</strong> {r.is_sample && <small>示例</small>}
      </button>{" "}
      {r.role} · {r.status}
      <div className="row">
        {p.statuses
          .filter((s) => s !== r.status)
          .map((s) => (
            <button
              disabled={p.disabled}
              key={s}
              onClick={(e) => {
                e.stopPropagation();
                p.move(r, s);
              }}
            >
              {s}
            </button>
          ))}
      </div>
      {p.tasks
        .filter((t) => t.record_id === r.id)
        .map((task) => (
          <Task key={task.id} task={task} {...p} />
        ))}
    </article>
  );
}
export function BoardView(p: Props) {
  return (
    <div className="board" aria-label="看板视图">
      {p.statuses.map((s) => (
        <section key={s}>
          <button aria-pressed={p.status === s} onClick={() => p.select(s)}>
            {s} · {p.records.filter((r) => r.status === s).length}
          </button>
          {p.records
            .filter((r) => r.status === s)
            .map((r) => (
              <Job key={r.id} r={r} p={p} />
            ))}
        </section>
      ))}
    </div>
  );
}
