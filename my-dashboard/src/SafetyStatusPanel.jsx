function getRowColor(isOk) {
  return isOk
    ? "text-emerald-400 border-emerald-500/40 bg-emerald-950/30"
    : "text-red-400 border-red-500/40 bg-red-950/30";
}

function Row({ label, value, isOk }) {
  return (
    <div
      className={`flex items-center justify-between px-3 py-2 rounded-lg border font-mono text-xs ${getRowColor(isOk)}`}
    >
      <span className="text-slate-400">{label}</span>

      <span className="font-semibold flex items-center gap-1.5">
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            isOk ? "bg-emerald-400" : "bg-red-500"
          }`}
        />
        {value}
      </span>
    </div>
  );
}

export default function SafetyStatusPanel({ telemetryData = {} }) {
  const { bmsStatus, ebsPosition } = telemetryData;

  const rows = [
    {
      label: "High Voltage BMS",
      value: bmsStatus,
      isOk: bmsStatus === "OK",
    },
    {
      label: "Emergency Braking System",
      value: ebsPosition,
      isOk: ebsPosition === "Retracted",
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