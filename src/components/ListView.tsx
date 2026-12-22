import { Job, type Props } from "./BoardView";
export function ListView(p: Props) {
  return (
    <div className="jobs" aria-label="列表视图">
      {p.records.map((r) => (
        <Job key={r.id} r={r} p={p} />
      ))}
    </div>
  );
}
