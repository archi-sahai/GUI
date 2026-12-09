// ---------------------------------------------------------------
// INVERTER: gate driver relay ON / OFF
//
// Props
//   confirmedOn : true | false | undefined
//                 real state reported back by the hardware (undefined =
//                 no feedback received yet)
//   requestedOn : true | false | null
//                 what the operator last asked for
//   onSet       : (on: boolean) => void
//   locked      : true while brakes are applied (normal or emergency).
//                 ON is blocked, OFF always works.
//   lockReasons : string[] shown under the buttons
//
// Shown inside the Propulsion panel, under the existing rows.
// ---------------------------------------------------------------

export default function InverterControl({
  confirmedOn,
  requestedOn = null,
  onSet,
  locked = false,
  lockReasons = [],
}) {
  const hasFeedback = typeof confirmedOn === "boolean";
  const shownOn = hasFeedback ? confirmedOn : requestedOn === true;
  const pending =
    requestedOn !== null && (!hasFeedback || confirmedOn !== requestedOn);

  const statusText = hasFeedback
    ? shownOn
      ? "ON"
      : "OFF"
    : requestedOn === null
    ? "NO DATA"
    : requestedOn
    ? "ON (unconfirmed)"
    : "OFF (unconfirmed)";

  const statusColor = hasFeedback
    ? shownOn
      ? "text-emerald-400"
      : "text-slate-300"
    : "text-amber-400";

  return (
    <div className="mt-3 pt-3 border-t border-slate-800/80">
      <div className="font-mono text-xs tracking-wider text-slate-400 uppercase mb-2">
        Inverter
      </div>

      <div className="flex items-center justify-between gap-3 font-mono text-sm">
        <span className="text-slate-300">Gate Driver Relay</span>

        <span className="flex gap-2">
          <button
            onClick={() => !locked && onSet && onSet(true)}
            disabled={locked}
            title={locked ? "Blocked while brakes are applied" : "Switch gate driver relay ON"}
            className={`px-4 py-1.5 rounded border font-bold transition-all ${
              shownOn
                ? "bg-emerald-950/80 border-emerald-500 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.35)]"
                : "bg-slate-950/50 border-slate-600 text-slate-300 hover:border-emerald-500"
            } ${locked ? "opacity-40 cursor-not-allowed" : "cursor-pointer"}`}
          >
            ON
          </button>
          <button
            onClick={() => onSet && onSet(false)}
            title="Switch gate driver relay OFF"
            className={`px-4 py-1.5 rounded border font-bold transition-all cursor-pointer ${
              !shownOn && (hasFeedback || requestedOn === false)
                ? "bg-red-950/80 border-red-500 text-red-300 shadow-[0_0_10px_rgba(239,68,68,0.35)]"
                : "bg-slate-950/50 border-slate-600 text-slate-300 hover:border-red-500"
            }`}
          >
            OFF
          </button>
        </span>
      </div>

      {locked && (
        <div className="mt-2 font-mono text-[11px] font-bold text-amber-400">
          DRIVE RELAY LOCKED OFF: {lockReasons.join("; ") || "brakes applied"}
        </div>
      )}

      <div className="flex items-center justify-between mt-2 font-mono text-[11px]">
        <span className="text-slate-500">GATE DRIVER STATE</span>
        <span className={`font-bold ${statusColor}`}>
          {statusText}
          {pending && hasFeedback ? " · waiting for hardware" : ""}
        </span>
      </div>
    </div>
  );
}