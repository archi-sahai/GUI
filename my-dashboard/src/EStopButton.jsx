import { useEffect } from "react";
import { AlertTriangle } from "lucide-react";

export default function EStopButton({ onTrigger, result }) {
  const handleTrigger = onTrigger;
  const latencyMs = result?.latencyMs ?? null;
  const isWithinSpec = Number.isFinite(latencyMs) && latencyMs < 100;
  useEffect(() => {
    const key = (e) => {
      if (
        !e.repeat &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "e" &&
        !e.target?.closest?.("input,textarea,[contenteditable=true]")
      )
        onTrigger();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onTrigger]);
  return (
    <div className="flex flex-col items-center gap-3">
      {/* Subtask 4.1: circular red button with alert icon */}
      <button
        onClick={handleTrigger}
        aria-label="Emergency Stop"
        className="w-28 h-28 rounded-full bg-red-600 hover:bg-red-500 active:bg-red-700
                   border-4 border-red-300/40 shadow-[0_0_25px_rgba(239,68,68,0.5)]
                   flex flex-col items-center justify-center gap-1
                   transition-colors duration-150 focus:outline-none
                   focus:ring-4 focus:ring-red-400/50"
      >
        <AlertTriangle className="w-8 h-8 text-white" strokeWidth={2.5} />
        <span className="text-white text-[11px] font-bold tracking-wide leading-tight">
          E-STOP
        </span>
      </button>

      <span className="text-slate-500 text-[11px] font-mono">
        Press{" "}
        <kbd className="px-1 py-0.5 bg-slate-800 rounded border border-slate-700">
          E
        </kbd>{" "}
        or click
      </span>

      {/* Live latency ticker */}
      <div className="font-mono text-xs flex items-center gap-2">
        <span className="text-slate-500">Master receipt RTT:</span>
        <span
          className={
            latencyMs === null
              ? "text-slate-600"
              : isWithinSpec
                ? "text-emerald-400"
                : "text-red-400"
          }
        >
          {latencyMs === null ? "--" : `${latencyMs.toFixed(0)} ms`}
        </span>
        <span className="text-slate-600">(req &lt;100 ms)</span>
      </div>
    </div>
  );
}
