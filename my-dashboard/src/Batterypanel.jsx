import { useEffect, useState } from "react";

function getSocColor(soc) {
  if (soc > 50) return "#34d399";
  if (soc > 20) return "#fbbf24";
  return "#f87171";
}

function SocReadout({ soc = 0 }) {
  return (
    <div className="flex flex-col items-center justify-center gap-0.5 py-2">
      <span
        className="font-mono text-3xl font-bold"
        style={{ color: getSocColor(soc) }}
      >
        {soc}%
      </span>
      <span className="text-slate-500 text-[10px] font-mono uppercase tracking-wider">
        State of Charge
      </span>
    </div>
  );
}

function MetricCell({ label, value, unit }) {
  return (
    <div className="bg-slate-950/50 border border-slate-800/60 rounded-lg px-3 py-2 flex flex-col">
      <span className="text-slate-500 text-[10px] font-mono uppercase tracking-wider">
        {label}
      </span>
      <span className="text-slate-100 text-sm font-mono font-semibold">
        {value}
        {unit && (
          <span className="text-slate-500 text-xs ml-0.5">{unit}</span>
        )}
      </span>
    </div>
  );
}

function ChannelControl({ channelLiveOn = null, onSetChannel }) {
  // The initial ON selection is visual. Only a click calls onSetChannel.
  const [selectedOn, setSelectedOn] = useState(true);
  const [request, setRequest] = useState(null);
  const [timedOut, setTimedOut] = useState(false);

  const hasLiveState = typeof channelLiveOn === "boolean";
  const matchesReport =
    request !== null && hasLiveState && request.on === channelLiveOn;

  // A new click starts a new timer, even if the same button is clicked twice.
  useEffect(() => {
    if (!request || request.failed || matchesReport) return;

    const remaining = Math.max(0, request.deadline - Date.now());
    const timer = setTimeout(() => setTimedOut(true), remaining);
    return () => clearTimeout(timer);
  }, [request, matchesReport]);

  function handleChannelChange(on) {
    setSelectedOn(on);
    setTimedOut(false);

    let failed = typeof onSetChannel !== "function";

    if (!failed) {
      try {
        // Older versions of the socket hook return undefined after a click.
        // An explicit false means the hook could not send the command.
        failed = onSetChannel(on) === false;
      } catch (error) {
        console.error("[GUI] Channel command failed:", error);
        failed = true;
      }
    }

    setRequest({ on, failed, deadline: Date.now() + 3000 });
  }

  let note = "";
  let noteClass = "text-slate-400";

  if (request?.failed) {
    note = "COMMAND NOT SENT";
    noteClass = "text-red-400";
  } else if (request && matchesReport) {
    note = "MATCHES LAST BMS REPORT";
    noteClass = "text-emerald-400";
  } else if (request && timedOut) {
    note = "NO MATCHING BMS REPORT";
    noteClass = "text-amber-400";
  } else if (request) {
    note = `REQUESTED ${request.on ? "ON" : "OFF"} — WAITING FOR BMS`;
    noteClass = "text-amber-400";
  }

  let liveLabel = "UNKNOWN";
  let liveClass = "text-slate-400";

  if (hasLiveState) {
    liveLabel = channelLiveOn ? "ON" : "OFF";
    liveClass = channelLiveOn ? "text-emerald-400" : "text-red-400";
  }

  function renderButton(on) {
    const selected = selectedOn === on;

    const selectedClass = on
      ? "bg-emerald-950/80 border-emerald-500 text-emerald-300"
      : "bg-red-950/80 border-red-500 text-red-300";

    const idleClass = on
      ? "bg-slate-950/50 border-slate-700 text-slate-400 hover:border-emerald-500"
      : "bg-slate-950/50 border-slate-700 text-slate-400 hover:border-red-500";

    return (
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => handleChannelChange(on)}
        className={`px-3 py-1 rounded text-xs font-mono font-bold border cursor-pointer select-none ${
          selected ? selectedClass : idleClass
        }`}
      >
        {on ? "ON" : "OFF"}
      </button>
    );
  }

  return (
    <div className="relative z-[100] flex flex-col gap-2 pt-2 border-t border-slate-800/80">
      <div className="flex items-center justify-between">
        <span className="text-xs font-mono text-slate-400">Channel</span>
        <div className="flex gap-1.5">
          {renderButton(true)}
          {renderButton(false)}
        </div>
      </div>

      <div className="flex items-center justify-between">
        <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider">
          BMS Live Channel
        </span>
        <span className={`text-[10px] font-mono font-bold ${liveClass}`}>
          {liveLabel}
        </span>
      </div>

      {note && (
        <div
          role="status"
          className={`text-[10px] font-mono font-bold ${noteClass}`}
        >
          {note}
        </div>
      )}
    </div>
  );
}

export default function BatteryPanel({ telemetryData = {}, onSetChannel }) {
  const {
    soc = 0,
    packVoltage = 0,
    packCurrent = 0,
    maxCellVoltage = 0,
    minCellVoltage = 0,
    maxCellTemp = 0,
    minCellTemp = 0,
    bmsStatus = "NO DATA",
    faultFlags = [],
    channelLiveOn = null,
  } = telemetryData;

  const metrics = [
    { label: "Pack Voltage", value: packVoltage, unit: "V" },
    { label: "Pack Current", value: packCurrent, unit: "A" },
    { label: "Max Cell Voltage", value: maxCellVoltage, unit: "V" },
    { label: "Min Cell Voltage", value: minCellVoltage, unit: "V" },
    { label: "Max Cell Temp", value: maxCellTemp, unit: "°C" },
    { label: "Min Cell Temp", value: minCellTemp, unit: "°C" },
  ];

  const statusClass =
    bmsStatus === "OK"
      ? "text-emerald-400"
      : bmsStatus === "NO DATA"
        ? "text-slate-400"
        : "text-red-400";

  return (
    <div className="flex flex-col gap-4">
      <SocReadout soc={soc} />

      <div className="grid grid-cols-2 gap-2">
        {metrics.map((metric) => (
          <MetricCell key={metric.label} {...metric} />
        ))}
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
        <span className="text-xs font-mono text-slate-500">BMS Status</span>
        <span className={`text-xs font-mono font-semibold ${statusClass}`}>
          {bmsStatus}
        </span>
      </div>

      <ChannelControl
        channelLiveOn={channelLiveOn}
        onSetChannel={onSetChannel}
      />

      {faultFlags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {faultFlags.map((flag) => (
            <span
              key={flag}
              className="px-2 py-0.5 rounded bg-red-950/60 border border-red-500/40 text-red-300 text-[10px] font-mono"
            >
              {flag}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}