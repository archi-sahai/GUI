import { useState, useEffect, useRef } from "react";

// Note: if the pod transmits at >= 2 Hz (every <= 500 ms), keep this aligned
// with your actual heartbeat interval (e.g. 1500 ms) unless Pilot reports sub-100 ms ages.
const HEARTBEAT_TIMEOUT_MS = 1500;

export default function CommHeartbeatPanel({
  links = [],
  systemFaults = [],
  onHeartbeatLoss,
}) {
  const [now, setNow] = useState(Date.now);
  const hadLossRef = useRef(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, []);

  const faultedSystemNames = new Set(systemFaults.map((f) => f.system));

  const evaluated = links.map((link) => {
    const hasReceived = link.lastHeartbeat !== null && link.lastHeartbeat !== undefined;
    const ageMs = hasReceived
      ? Number.isFinite(link.pilotAgeMs)
        ? link.pilotAgeMs
        : Math.max(0, now - link.lastHeartbeat)
      : null;

    const heartbeatStale = hasReceived && ageMs > HEARTBEAT_TIMEOUT_MS;
    const latencyFault = faultedSystemNames.has(link.name);

    let status = "OK";
    if (!hasReceived) status = "NO DATA";
    else if (heartbeatStale || latencyFault) status = "FAULT";

    return { ...link, ageMs, heartbeatStale, latencyFault, status };
  });

  useEffect(() => {
    const anyLost = evaluated.some((l) => l.heartbeatStale);
    if (anyLost && !hadLossRef.current) {
      hadLossRef.current = true;
      onHeartbeatLoss?.();
    } else if (!anyLost) {
      hadLossRef.current = false;
    }
  }, [evaluated, onHeartbeatLoss]);

  return (
    <div className="flex flex-col gap-2">
      {evaluated.map((link) => {
        const badgeStyle =
          link.status === "FAULT"
            ? "text-red-300 bg-red-950/60 border border-red-500/40"
            : link.status === "NO DATA"
              ? "text-slate-400 bg-slate-900 border border-slate-700"
              : "text-emerald-400";

        return (
          <div key={link.name} className="flex items-center justify-between gap-2">
            <span className="text-slate-200 font-mono text-sm font-semibold">
              {link.name}
            </span>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono text-slate-500">
                {link.ageMs !== null ? `${Math.round(link.ageMs)} ms` : "--"}
              </span>
              <span className={`text-xs font-mono font-bold px-2 py-0.5 rounded ${badgeStyle}`}>
                {link.status}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}