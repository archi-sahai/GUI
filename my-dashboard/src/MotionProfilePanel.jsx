import { useState, useEffect, useRef, useMemo } from "react";
import { Play, Square, RotateCcw, Download } from "lucide-react";

const SAMPLE_INTERVAL_MS = 250; // 4 Hz run trace sampling
const AUTO_START_THRESHOLD_MPS = 0.2;

function buildProfile(peakSpeed, accelS, cruiseS, brakeS) {
  const t1 = Math.max(0.5, Number(accelS) || 0);
  const t2 = t1 + Math.max(0, Number(cruiseS) || 0);
  const t3 = t2 + Math.max(0.5, Number(brakeS) || 0);
  const t4 = t3 + 2;
  const v = Math.max(0.5, Number(peakSpeed) || 10);

  return [
    { elapsed_s: 0, target_speed_mps: 0.0, phase: "ACCEL" },
    { elapsed_s: t1, target_speed_mps: v, phase: "CRUISE" },
    { elapsed_s: t2, target_speed_mps: v, phase: "BRAKING" },
    { elapsed_s: t3, target_speed_mps: 0.0, phase: "STOP" },
    { elapsed_s: t4, target_speed_mps: 0.0, phase: "STOP" },
  ];
}

function getProfileAt(profile, elapsedS) {
  if (elapsedS <= profile[0].elapsed_s) {
    return {
      target_speed_mps: profile[0].target_speed_mps,
      phase: profile[0].phase,
    };
  }
  for (let i = 0; i < profile.length - 1; i++) {
    const a = profile[i];
    const b = profile[i + 1];
    if (elapsedS <= b.elapsed_s) {
      const span = b.elapsed_s - a.elapsed_s;
      const ratio = span > 0 ? (elapsedS - a.elapsed_s) / span : 1;
      const target = a.target_speed_mps + ratio * (b.target_speed_mps - a.target_speed_mps);
      return {
        target_speed_mps: +target.toFixed(3),
        phase: a.phase,
      };
    }
  }
  const last = profile[profile.length - 1];
  return { target_speed_mps: last.target_speed_mps, phase: last.phase };
}

function buildSegments(samples) {
  const segments = [];
  let current = [];
  for (const s of samples) {
    if (typeof s.actual_speed_mps === "number" && Number.isFinite(s.actual_speed_mps)) {
      current.push(s);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export default function MotionProfilePanel({
  measuredSpeed,
  telemetry,
  sensors = {},
}) {
  // Editable profile parameters (modifiable to match actual pod run)
  const [peakSpeed, setPeakSpeed] = useState(10);
  const [accelS, setAccelS] = useState(5);
  const [cruiseS, setCruiseS] = useState(10);
  const [brakeS, setBrakeS] = useState(5);
  const [toleranceMps, setToleranceMps] = useState(""); // blank = no tolerance band / no verdict
  const [autoStart, setAutoStart] = useState(true);

  const [running, setRunning] = useState(false);
  const [runStartMs, setRunStartMs] = useState(null);
  const [elapsedS, setElapsedS] = useState(0);
  const [samples, setSamples] = useState([]);

  const profile = useMemo(
    () => buildProfile(peakSpeed, accelS, cruiseS, brakeS),
    [peakSpeed, accelS, cruiseS, brakeS]
  );
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const speedRef = useRef(measuredSpeed);
  speedRef.current = measuredSpeed;

  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;

  const sensorsRef = useRef(sensors);
  sensorsRef.current = sensors;

  const captureSample = (tSec) => {
    const { target_speed_mps, phase } = getProfileAt(profileRef.current, tSec);
    const spd = speedRef.current;
    const tel = telemetryRef.current || {};
    const sns = sensorsRef.current || {};

    const actual =
      spd && !spd.stale && typeof spd.mps === "number" && Number.isFinite(spd.mps)
        ? +spd.mps.toFixed(3)
        : null;

    const rtdVals = [1, 2, 3, 4, 5, 6]
      .map((i) => sns[`RTD Sensor ${i}`]?.v)
      .filter((v) => typeof v === "number" && Number.isFinite(v));
    const maxRtd = rtdVals.length ? +Math.max(...rtdVals).toFixed(2) : "";
    const pressure = Number.isFinite(sns["Pressure Sensor 1"]?.v)
      ? +sns["Pressure Sensor 1"].v.toFixed(2)
      : "";

    return {
      timestamp_iso: new Date().toISOString(),
      elapsed_s: +tSec.toFixed(2),
      phase,
      target_speed_mps,
      actual_speed_mps: actual,
      hall1_stale: actual === null ? "true" : "false",
      pack_voltage_v: Number.isFinite(tel.packVoltage) ? tel.packVoltage : "",
      pack_current_a: Number.isFinite(tel.packCurrent) ? tel.packCurrent : "",
      max_rtd_c: maxRtd,
      pressure_kpa: pressure,
    };
  };

  const handleStart = () => {
    const now = Date.now();
    setRunStartMs(now);
    setElapsedS(0);
    setSamples([captureSample(0)]);
    setRunning(true);
  };

  const handleStop = () => setRunning(false);

  const handleReset = () => {
    setRunning(false);
    setRunStartMs(null);
    setElapsedS(0);
    setSamples([]);
  };

  // Optional auto-start when live Hall 1 speed crosses threshold
  useEffect(() => {
    if (
      autoStart &&
      !running &&
      runStartMs === null &&
      measuredSpeed &&
      !measuredSpeed.stale &&
      typeof measuredSpeed.mps === "number" &&
      measuredSpeed.mps > AUTO_START_THRESHOLD_MPS
    ) {
      handleStart();
    }
  }, [autoStart, running, runStartMs, measuredSpeed]);

  useEffect(() => {
    if (!running || runStartMs === null) return;
    const id = setInterval(() => {
      const tSec = (Date.now() - runStartMs) / 1000;
      setElapsedS(tSec);
      setSamples((prev) => [...prev, captureSample(tSec)]);
    }, SAMPLE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [running, runStartMs]);

  const handleDownloadCsv = () => {
    if (samples.length === 0) return;
    const headers = [
      "timestamp_iso",
      "elapsed_s",
      "phase",
      "target_speed_mps",
      "actual_speed_mps",
      "hall1_stale",
      "pack_voltage_v",
      "pack_current_a",
      "max_rtd_c",
      "pressure_kpa",
    ];
    const rows = samples.map((row) =>
      headers
        .map((h) => (row[h] === null || row[h] === undefined ? "" : row[h]))
        .join(",")
    );
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `run_trace_${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const tolVal = Number(toleranceMps);
  const hasTolerance = toleranceMps !== "" && Number.isFinite(tolVal) && tolVal > 0;

  // Chart geometry (auto-extends X-axis if actual pod run exceeds planned duration)
  const W = 820;
  const H = 280;
  const PAD = { top: 18, right: 24, bottom: 34, left: 48 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const plannedDuration = profile[profile.length - 1].elapsed_s;
  const maxX = Math.max(plannedDuration, elapsedS, 1);
  const maxMeasured = samples.reduce(
    (m, s) => (typeof s.actual_speed_mps === "number" ? Math.max(m, s.actual_speed_mps) : m),
    0
  );
  const maxY = Math.max(
    (Number(peakSpeed) || 10) + (hasTolerance ? tolVal : 0) + 2,
    Math.ceil(maxMeasured + 1)
  );

  const xOf = (t) => PAD.left + (t / maxX) * plotW;
  const yOf = (v) => PAD.top + plotH - (Math.max(0, v) / maxY) * plotH;

  const targetPoints = profile
    .map((p) => `${xOf(p.elapsed_s).toFixed(1)},${yOf(p.target_speed_mps).toFixed(1)}`)
    .join(" ");

  const tolerancePolygon = hasTolerance
    ? [
        ...profile.map(
          (p) =>
            `${xOf(p.elapsed_s).toFixed(1)},${yOf(
              p.target_speed_mps + tolVal
            ).toFixed(1)}`
        ),
        ...[...profile].reverse().map(
          (p) =>
            `${xOf(p.elapsed_s).toFixed(1)},${yOf(
              Math.max(0, p.target_speed_mps - tolVal)
            ).toFixed(1)}`
        ),
      ].join(" ")
    : null;

  const measuredSegments = buildSegments(samples);
  const currentProfile = getProfileAt(profile, elapsedS);
  const liveActual =
    measuredSpeed && !measuredSpeed.stale && typeof measuredSpeed.mps === "number"
      ? measuredSpeed.mps
      : null;

  const yTicks = [0, maxY * 0.25, maxY * 0.5, maxY * 0.75, maxY].map((v) => +v.toFixed(1));
  const xTicks = [0, maxX * 0.25, maxX * 0.5, maxX * 0.75, maxX].map((v) => +v.toFixed(1));

  return (
    <div className="space-y-4">
      {/* Editable Profile Timing Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-end justify-between gap-4 font-mono text-xs">
        <div className="flex flex-wrap items-end gap-3">
          {[
            { label: "Peak (m/s)", val: peakSpeed, set: setPeakSpeed, step: 0.5 },
            { label: "Accel (s)", val: accelS, set: setAccelS, step: 0.5 },
            { label: "Cruise (s)", val: cruiseS, set: setCruiseS, step: 0.5 },
            { label: "Braking (s)", val: brakeS, set: setBrakeS, step: 0.5 },
          ].map(({ label, val, set, step }) => (
            <label key={label} className="flex flex-col gap-1 text-slate-400">
              <span>{label}</span>
              <input
                type="number"
                min="0"
                step={step}
                disabled={running}
                value={val}
                onChange={(e) => set(e.target.value)}
                className="w-24 px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 disabled:opacity-50"
              />
            </label>
          ))}
          <label className="flex flex-col gap-1 text-slate-400">
            <span>Tolerance (+/- m/s)</span>
            <input
              type="number"
              min="0"
              step="0.1"
              placeholder="None"
              disabled={running}
              value={toleranceMps}
              onChange={(e) => setToleranceMps(e.target.value)}
              className="w-28 px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 disabled:opacity-50"
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-slate-300 cursor-pointer pb-1">
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(e) => setAutoStart(e.target.checked)}
            className="accent-cyan-400"
          />
          Auto-start on pod motion (&gt; {AUTO_START_THRESHOLD_MPS} m/s)
        </label>
      </div>

      {/* Live Readout + Run Controls */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
          <div className="flex flex-wrap items-center gap-5">
            <div>
              <span className="text-slate-500">ELAPSED </span>
              <strong className="text-slate-100 text-sm">{elapsedS.toFixed(1)} s</strong>
            </div>
            <div>
              <span className="text-slate-500">PHASE </span>
              <strong className="text-cyan-400 text-sm">
                {runStartMs !== null ? currentProfile.phase : "READY"}
              </strong>
            </div>
            <div>
              <span className="text-slate-500">TARGET </span>
              <strong className="text-amber-300 text-sm">
                {currentProfile.target_speed_mps.toFixed(2)} m/s
              </strong>
            </div>
            <div>
              <span className="text-slate-500">ACTUAL (Hall 1) </span>
              <strong
                className={`text-sm ${
                  liveActual !== null ? "text-emerald-400" : "text-amber-400"
                }`}
              >
                {liveActual !== null ? `${liveActual.toFixed(2)} m/s` : "STALE"}
              </strong>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!running ? (
              <button
                onClick={handleStart}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" /> Start Run
              </button>
            ) : (
              <button
                onClick={handleStop}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600/20 border border-red-500/50 text-red-300 hover:bg-red-600/30 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" /> Stop Run
              </button>
            )}
            <button
              onClick={handleReset}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
            <button
              onClick={handleDownloadCsv}
              disabled={samples.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600/20 border border-cyan-500/50 text-cyan-300 hover:bg-cyan-600/30 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Run CSV ({samples.length})
            </button>
          </div>
        </div>

        {/* SVG Chart */}
        <div className="w-full rounded-lg border border-slate-800 bg-slate-950/70 p-3">
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-72 overflow-visible">
            {yTicks.map((val) => (
              <g key={`y-${val}`}>
                <line
                  x1={PAD.left}
                  y1={yOf(val)}
                  x2={W - PAD.right}
                  y2={yOf(val)}
                  stroke="#1e293b"
                  strokeWidth="1"
                />
                <text
                  x={PAD.left - 8}
                  y={yOf(val) + 4}
                  textAnchor="end"
                  className="fill-slate-500 font-mono text-[10px]"
                >
                  {val}
                </text>
              </g>
            ))}

            {xTicks.map((val) => (
              <text
                key={`x-${val}`}
                x={xOf(val)}
                y={H - 8}
                textAnchor="middle"
                className="fill-slate-500 font-mono text-[10px]"
              >
                {val}s
              </text>
            ))}

            <text
              x={14}
              y={PAD.top + plotH / 2}
              textAnchor="middle"
              transform={`rotate(-90 14 ${PAD.top + plotH / 2})`}
              className="fill-slate-500 font-mono text-[10px]"
            >
              Speed (m/s)
            </text>

            {tolerancePolygon && (
              <polygon points={tolerancePolygon} fill="rgba(251, 191, 36, 0.14)" />
            )}

            <polyline
              fill="none"
              stroke="#fbbf24"
              strokeWidth="2"
              strokeDasharray="6 4"
              points={targetPoints}
            />

            {measuredSegments.map((seg, idx) =>
              seg.length === 1 ? (
                <circle
                  key={`pt-${idx}`}
                  cx={xOf(seg[0].elapsed_s)}
                  cy={yOf(seg[0].actual_speed_mps)}
                  r="2.5"
                  fill="#34d399"
                />
              ) : (
                <polyline
                  key={`seg-${idx}`}
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="2.5"
                  points={seg
                    .map(
                      (s) =>
                        `${xOf(s.elapsed_s).toFixed(1)},${yOf(
                          s.actual_speed_mps
                        ).toFixed(1)}`
                    )
                    .join(" ")}
                />
              )
            )}

            {runStartMs !== null && (
              <line
                x1={xOf(elapsedS)}
                y1={PAD.top}
                x2={xOf(elapsedS)}
                y2={PAD.top + plotH}
                stroke="#38bdf8"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
            )}
          </svg>

          <div className="flex flex-wrap items-center gap-5 px-2 pt-2 font-mono text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-5 border-t-2 border-dashed border-amber-400" />
              Approved Target ({peakSpeed} m/s peak, {plannedDuration}s total)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-5 border-t-2 border-emerald-400" />
              Measured Hall 1 (gaps = stale telemetry)
            </span>
            {hasTolerance && (
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-3 h-3 bg-amber-400/25 border border-amber-400/50" />
                Tolerance (+/- {tolVal} m/s)
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}