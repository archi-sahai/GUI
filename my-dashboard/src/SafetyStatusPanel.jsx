function getRowStyle(status) {
  if (status === "ok") {
    return {
      box: "text-emerald-400 border-emerald-500/40 bg-emerald-950/30",
      dot: "bg-emerald-400",
    };
  }
  if (status === "warn") {
    return {
      box: "text-amber-300 border-amber-500/40 bg-amber-950/30",
      dot: "bg-amber-400",
    };
  }
  return {
    box: "text-red-400 border-red-500/40 bg-red-950/30",
    dot: "bg-red-500",
  };
}

function Row({ label, value, status }) {
  const style = getRowStyle(status);
  return (
    <div
      className={`flex items-center justify-between px-3 py-2 rounded-lg border font-mono text-xs ${style.box}`}
    >
      <span className="text-slate-400">{label}</span>

      <span className="font-semibold flex items-center gap-1.5">
        <span className={`w-1.5 h-1.5 rounded-full ${style.dot}`} />
        {value || "NO DATA"}
      </span>
    </div>
  );
}

export default function SafetyStatusPanel({ telemetryData = {} }) {
  const { bmsStatus = "NO DATA", ebsPosition = "Unknown (Stale)" } = telemetryData;

  const bmsState =
    bmsStatus === "OK" ? "ok" : bmsStatus === "NO DATA" ? "warn" : "fault";

  const ebsState =
    ebsPosition === "Retracted"
      ? "ok"
      : ebsPosition === "Deploying..." || ebsPosition === "Unknown (Stale)"
        ? "warn"
        : "fault";

  const rows = [
    {
      label: "High Voltage BMS",
      value: bmsStatus,
      status: bmsState,
    },
    {
      label: "Emergency Braking System",
      value: ebsPosition,
      status: ebsState,
    },
  ];

  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((row) => (
        <Row key={row.label} {...row} />
      ))}
    </div>
  );
}