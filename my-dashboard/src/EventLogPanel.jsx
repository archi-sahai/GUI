// ---------------------------------------------------------------
// EVENT LOG PANEL
//
// Props
//   events      : [{ id, t, severity, source, cause }]
//   onClear     : () => void
//   onDownload  : () => void   (CSV)
//   dataRate    : { hz, ageMs }   live data rate from the bridge
// ---------------------------------------------------------------

const SEVERITY_STYLE = {
  info: "text-slate-400",
  warning: "text-amber-400",
  error: "text-red-400",
  critical: "text-red-300 font-bold",
};

const ROW_STYLE = {
  info: "",
  warning: "bg-amber-950/20",
  error: "bg-red-950/20",
  critical: "bg-red-950/40",
};

function fmtTime(t) {
  const d = new Date(t);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(
    d.getMilliseconds(),
    3
  )}`;
}

export default function EventLogPanel({
  events = [],
  onClear,
  onDownload,
  dataRate = { hz: 0, ageMs: null },
}) {
  // Newest first
  const rows = [...events].reverse().slice(0, 200);

  const rateOk = dataRate.hz >= 2;
  const rateText =
    dataRate.ageMs == null
      ? "NO DATA"
      : `${dataRate.hz.toFixed(1)} Hz · last ${(dataRate.ageMs / 1000).toFixed(1)} s ago`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
        <span className="text-slate-400">{events.length} events</span>

        <span
          className={`px-1.5 py-0.5 rounded border text-[11px] ${
            dataRate.ageMs == null
              ? "border-slate-600 text-slate-400"
              : rateOk
              ? "border-emerald-500/50 text-emerald-300"
              : "border-amber-500/50 text-amber-300"
          }`}
          title="Refresh rate of data arriving from the bridge (requirement: 2 Hz or faster)"
        >
          DATA {rateText}
        </span>

        <span className="ml-auto flex gap-2">
          <button
            onClick={onDownload}
            disabled={!events.length}
            className="px-3 py-1 rounded border border-slate-600 text-slate-200 hover:border-cyan-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Download CSV
          </button>
          <button
            onClick={() => {
              if (window.confirm("Clear the event log?")) onClear && onClear();
            }}
            disabled={!events.length}
            className="px-3 py-1 rounded border border-slate-600 text-slate-200 hover:border-red-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            Clear
          </button>
        </span>
      </div>

      <div className="max-h-64 overflow-y-auto rounded-md border border-slate-800/80">
        {rows.length === 0 ? (
          <div className="p-3 font-mono text-xs text-slate-500">No events yet.</div>
        ) : (
          <table className="w-full font-mono text-xs">
            <thead className="sticky top-0 bg-slate-900 text-slate-400">
              <tr className="text-left">
                <th className="px-2 py-1 w-32">Time</th>
                <th className="px-2 py-1 w-24">Level</th>
                <th className="px-2 py-1 w-36">Source</th>
                <th className="px-2 py-1">Cause</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className={`border-t border-slate-800/60 ${ROW_STYLE[e.severity] || ""}`}>
                  <td className="px-2 py-1 text-slate-300 whitespace-nowrap">{fmtTime(e.t)}</td>
                  <td className={`px-2 py-1 uppercase ${SEVERITY_STYLE[e.severity] || "text-slate-400"}`}>
                    {e.severity}
                  </td>
                  <td className="px-2 py-1 text-slate-200">{e.source}</td>
                  <td className="px-2 py-1 text-slate-100">{e.cause}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}