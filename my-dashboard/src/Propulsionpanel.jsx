// ---------------------------------------------------------------
// Status pill — same visual language as SafetyStatusPanel's rows:
// dark box, label left, colored dot + word on the right.
// ---------------------------------------------------------------
function StatusPill({ label, status }) {
  const normalized = String(status).toUpperCase();

  const style = () => {
    switch (normalized) {
      case "READY":
      case "ENABLED":
      case "OK":
        return "text-emerald-400";
      case "FAULT":
      case "DISABLED":
      case "ERROR":
        return "text-red-400";
      default: // e.g. STANDBY, INIT
        return "text-amber-400";
    }
  };

  return (
    <div className="flex items-center justify-between bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2">
      <span className="font-mono text-xs text-slate-400">{label}</span>
      <span className={`font-mono text-xs font-bold flex items-center gap-1.5 ${style()}`}>
        <span className="w-1.5 h-1.5 rounded-full bg-current" />
        {status}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------
// PropulsionPanel
// ---------------------------------------------------------------
// Expects telemetryData to carry:
//   propulsionStatus      string  ("ENABLED" | "DISABLED" | ...)
//
// DC-link voltage was removed (no DC-link capacitor any more).
// ---------------------------------------------------------------
export default function PropulsionPanel({ telemetryData }) {
  const {
    propulsionStatus = "ENABLED",
  } = telemetryData || {};

  return (
    <div className="flex flex-col gap-2.5">
      <StatusPill label="Propulsion System" status={propulsionStatus} />
    </div>
  );
}