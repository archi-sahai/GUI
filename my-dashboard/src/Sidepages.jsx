import { BOUNDS, AXES, boundsFor, checkCriticalSignals, outside } from "./criticalSignalBounds";
import { SENSOR_GROUPS } from "./Sensorpanel";
import { useState, useEffect, useRef } from "react";
import {
  ArrowLeft,
  TrendingUp,
  Activity,
  Thermometer,
  ShieldCheck,
  Navigation,
  ClipboardList,
  Download,
  Trash2,
  RotateCcw,
  Play,
  Square,
} from "lucide-react";
import ThemeToggle from "./ThemeToggle";

// ---------------------------------------------------------------
// Full-page diagnostics: Motion Profile / Sensor Health / Temps / Integrity / IMU / Events
// ---------------------------------------------------------------

export const PAGES = ["motion", "health", "temps", "integrity", "imu", "events"];

// Approved motion profile (code-only, not editable live).
// Update these breakpoints in code to match the team's approved run profile.
const APPROVED_PROFILE = [
  { elapsed_s: 0, target_speed_mps: 0.0, phase: "ACCEL" },
  { elapsed_s: 5, target_speed_mps: 10.0, phase: "CRUISE" },
  { elapsed_s: 15, target_speed_mps: 10.0, phase: "BRAKING" },
  { elapsed_s: 20, target_speed_mps: 0.0, phase: "STOP" },
  { elapsed_s: 22, target_speed_mps: 0.0, phase: "STOP" },
];

// Set to a positive number (e.g. 0.5) in code if a tolerance band is agreed upon.
// Leave as null to omit the tolerance band and pass/fail verdict.
const TOLERANCE_MPS = null;

const PROFILE_DURATION_S = APPROVED_PROFILE[APPROVED_PROFILE.length - 1].elapsed_s;
const PROFILE_MAX_SPEED_MPS = Math.max(
  10,
  ...APPROVED_PROFILE.map((p) => p.target_speed_mps)
);
const MOTION_SAMPLE_MS = 250; // 4 Hz run trace sampling

const TEMP_COLORS = [
  "#34d399",
  "#60a5fa",
  "#fbbf24",
  "#f472b6",
  "#a78bfa",
  "#fb923c",
];
const HISTORY = 120;
const TRACK_LENGTH_M = 1000;
const STALE_MS = 3000;

const num = (v) => typeof v === "number" && Number.isFinite(v);

function getProfileAt(elapsedS) {
  if (elapsedS <= APPROVED_PROFILE[0].elapsed_s) {
    return {
      target_speed_mps: APPROVED_PROFILE[0].target_speed_mps,
      phase: APPROVED_PROFILE[0].phase,
    };
  }
  for (let i = 0; i < APPROVED_PROFILE.length - 1; i++) {
    const a = APPROVED_PROFILE[i];
    const b = APPROVED_PROFILE[i + 1];
    if (elapsedS <= b.elapsed_s) {
      const span = b.elapsed_s - a.elapsed_s;
      const ratio = span > 0 ? (elapsedS - a.elapsed_s) / span : 1;
      const target =
        a.target_speed_mps + ratio * (b.target_speed_mps - a.target_speed_mps);
      return {
        target_speed_mps: +target.toFixed(3),
        phase: a.phase,
      };
    }
  }
  const last = APPROVED_PROFILE[APPROVED_PROFILE.length - 1];
  return { target_speed_mps: last.target_speed_mps, phase: last.phase };
}

function buildSpeedSegments(samples) {
  const segments = [];
  let current = [];
  for (const s of samples) {
    if (num(s.actual_speed_mps)) {
      current.push(s);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

// ---------------- tiny hash router (no dependency) ----------------
export function useHashPage() {
  const read = () => {
    const h = window.location.hash.replace(/^#\/?/, "");
    return PAGES.includes(h) ? h : "main";
  };
  const [page, setPageState] = useState(read);

  useEffect(() => {
    const onHash = () => setPageState(read());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const setPage = (p) => {
    const nextHash = p === "main" ? "#/" : `#/${p}`;
    window.location.hash = nextHash;
    setPageState(p);
  };

  return [page, setPage];
}

// ---------------- recorder (history + run integrity) ----------------
export function analyze(samples, periodMs) {
  const n = samples.length;
  if (n < 3) return { verdict: "NO RUN", checks: [], n, durMs: 0 };

  const durMs = samples[n - 1].t - samples[0].t;
  const expected = Math.max(1, Math.round(durMs / periodMs) + 1);
  const lossPct = Math.max(0, (1 - n / expected) * 100);

  let maxGap = 0,
    nonMono = 0;
  for (let i = 1; i < n; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    if (dt <= 0) nonMono++;
    maxGap = Math.max(maxGap, dt);
  }

  let badTemp = 0,
    spikes = 0;
  const flat = [];
  for (let s = 0; s < 6; s++) {
    const col = samples.map((r) => r.temps?.[s]);
    badTemp += col.filter((v) => outside(v, BOUNDS.rtdTemp)).length;
    for (let i = 1; i < col.length; i++) {
      if (num(col[i]) && num(col[i - 1]) && Math.abs(col[i] - col[i - 1]) > 5) {
        spikes++;
      }
    }
    const vals = col.filter(num);
    if (vals.length >= 10 && Math.max(...vals) - Math.min(...vals) < 0.05) {
      flat.push(s + 1);
    }
  }

  let badImu = 0,
    jumps = 0;
  for (let i = 0; i < n; i++) {
    const m = samples[i].imu;
    if (
      !m ||
      ![m.ax, m.ay, m.az, m.velocity, m.position].every(num) ||
      !checkCriticalSignals({ imu: m }).ok
    ) {
      badImu++;
    }
    if (
      i > 0 &&
      m &&
      samples[i - 1].imu &&
      num(m.position) &&
      num(samples[i - 1].imu.position)
    ) {
      const dt = (samples[i].t - samples[i - 1].t) / 1000;
      const maxMove = (Math.abs(m.velocity) + 5) * dt * 1.5 + 0.5;
      if (Math.abs(m.position - samples[i - 1].imu.position) > maxMove) jumps++;
    }
  }

  const checks = [
    {
      name: "Sample loss",
      value: `${lossPct.toFixed(1)}% (${n}/${expected})`,
      level: lossPct > 10 ? "FAIL" : lossPct > 2 ? "WARN" : "PASS",
    },
    {
      name: "Largest gap",
      value: `${(maxGap / 1000).toFixed(2)} s`,
      level: maxGap > periodMs * 5 ? "FAIL" : maxGap > periodMs * 2.5 ? "WARN" : "PASS",
    },
    {
      name: "Timestamps in order",
      value: nonMono ? `${nonMono} out of order` : "OK",
      level: nonMono ? "FAIL" : "PASS",
    },
    {
      name: "Temp values valid",
      value: badTemp ? `${badTemp} missing/out of range` : "OK",
      level: badTemp ? "FAIL" : "PASS",
    },
    {
      name: "Temp spikes (>5 C/sample)",
      value: spikes ? `${spikes}` : "none",
      level: spikes ? "WARN" : "PASS",
    },
    {
      name: "Stuck temp sensors",
      value: flat.length ? `sensor ${flat.join(", ")}` : "none",
      level: flat.length ? "WARN" : "PASS",
    },
    {
      name: "IMU values valid",
      value: badImu ? `${badImu} bad samples` : "OK",
      level: badImu ? "FAIL" : "PASS",
    },
    {
      name: "IMU position jumps",
      value: jumps ? `${jumps}` : "none",
      level: jumps ? "WARN" : "PASS",
    },
  ];

  const verdict = checks.some((c) => c.level === "FAIL")
    ? "FAIL"
    : checks.some((c) => c.level === "WARN")
      ? "WARN"
      : "PASS";

  return { verdict, checks, n, durMs };
}

export function useSideRecorder(data, samplePeriodMs = 1000) {
  const [history, setHistory] = useState([]);
  const [report, setReport] = useState(null);
  const [running, setRunning] = useState(false);

  const runSamples = useRef([]);
  const runningRef = useRef(false);
  const stillSince = useRef(null);

  useEffect(() => {
    if (!data) return;
    const now = Date.now();
    const temps = Array.isArray(data.temps) ? data.temps : null;
    if (temps) setHistory((h) => [...h, temps].slice(-HISTORY));

    const sample = { t: now, temps, imu: data.imu ?? null };
    const v = data.imu?.velocity;

    if (num(v) && Math.abs(v) > 0.5) {
      if (!runningRef.current) {
        runningRef.current = true;
        runSamples.current = [];
        setRunning(true);
      }
      stillSince.current = null;
    } else if (runningRef.current) {
      if (stillSince.current === null) {
        stillSince.current = now;
      } else if (now - stillSince.current >= 4000) {
        runningRef.current = false;
        stillSince.current = null;
        setRunning(false);
        setReport(analyze(runSamples.current, samplePeriodMs));
      }
    }

    if (runningRef.current) {
      runSamples.current.push(sample);
    }
  }, [data, samplePeriodMs]);

  const analyzeNow = () => {
    setReport(analyze(runSamples.current, samplePeriodMs));
  };

  const clear = () => {
    runSamples.current = [];
    runningRef.current = false;
    stillSince.current = null;
    setRunning(false);
    setReport(null);
    setHistory([]);
  };

  return { history, report, running, analyzeNow, clear };
}

// ---------------- Motion Profile view (SR.7.5) ----------------
function MotionProfileView({ measuredSpeed, telemetry, sensors = {} }) {
  const [running, setRunning] = useState(false);
  const [runStartMs, setRunStartMs] = useState(null);
  const [elapsedS, setElapsedS] = useState(0);
  const [samples, setSamples] = useState([]);

  const speedRef = useRef(measuredSpeed);
  speedRef.current = measuredSpeed;

  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;

  const sensorsRef = useRef(sensors);
  sensorsRef.current = sensors;

  const captureSample = (tSec) => {
    const { target_speed_mps, phase } = getProfileAt(tSec);
    const spd = speedRef.current;
    const tel = telemetryRef.current || {};
    const sns = sensorsRef.current || {};

    const actual =
      spd && !spd.stale && num(spd.mps) ? +spd.mps.toFixed(3) : null;

    const rtdVals = [1, 2, 3, 4, 5, 6]
      .map((i) => sns[`RTD Sensor ${i}`]?.v)
      .filter(num);
    const maxRtd = rtdVals.length ? +Math.max(...rtdVals).toFixed(2) : "";
    const pressure = num(sns["Pressure Sensor 1"]?.v)
      ? +sns["Pressure Sensor 1"].v.toFixed(2)
      : "";

    return {
      timestamp_iso: new Date().toISOString(),
      elapsed_s: +tSec.toFixed(2),
      phase,
      target_speed_mps,
      actual_speed_mps: actual,
      hall1_stale: actual === null ? "true" : "false",
      pack_voltage_v: num(tel.packVoltage) ? tel.packVoltage : "",
      pack_current_a: num(tel.packCurrent) ? tel.packCurrent : "",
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

  // Auto-start run alignment when Hall 1 detects pod motion (> 0.2 m/s)
  useEffect(() => {
    if (
      !running &&
      runStartMs === null &&
      measuredSpeed &&
      !measuredSpeed.stale &&
      num(measuredSpeed.mps) &&
      measuredSpeed.mps > 0.2
    ) {
      handleStart();
    }
  }, [running, runStartMs, measuredSpeed]);

  useEffect(() => {
    if (!running || runStartMs === null) return;
    const id = setInterval(() => {
      const tSec = (Date.now() - runStartMs) / 1000;
      setElapsedS(tSec);
      setSamples((prev) => [...prev, captureSample(tSec)]);
    }, MOTION_SAMPLE_MS);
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

  const W = 820;
  const H = 280;
  const PAD = { top: 18, right: 24, bottom: 34, left: 48 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const maxX = Math.max(PROFILE_DURATION_S, elapsedS, 1);
  const maxMeasured = samples.reduce(
    (m, s) => (num(s.actual_speed_mps) ? Math.max(m, s.actual_speed_mps) : m),
    0
  );
  const maxY = Math.max(
    PROFILE_MAX_SPEED_MPS + (TOLERANCE_MPS || 0) + 2,
    Math.ceil(maxMeasured + 1)
  );

  const xOf = (t) => PAD.left + (t / maxX) * plotW;
  const yOf = (v) => PAD.top + plotH - (Math.max(0, v) / maxY) * plotH;

  const targetPoints = APPROVED_PROFILE.map(
    (p) => `${xOf(p.elapsed_s).toFixed(1)},${yOf(p.target_speed_mps).toFixed(1)}`
  ).join(" ");

  const tolerancePolygon =
    typeof TOLERANCE_MPS === "number" && TOLERANCE_MPS > 0
      ? [
          ...APPROVED_PROFILE.map(
            (p) =>
              `${xOf(p.elapsed_s).toFixed(1)},${yOf(
                p.target_speed_mps + TOLERANCE_MPS
              ).toFixed(1)}`
          ),
          ...[...APPROVED_PROFILE].reverse().map(
            (p) =>
              `${xOf(p.elapsed_s).toFixed(1)},${yOf(
                Math.max(0, p.target_speed_mps - TOLERANCE_MPS)
              ).toFixed(1)}`
          ),
        ].join(" ")
      : null;

  const measuredSegments = buildSpeedSegments(samples);
  const currentProfile = getProfileAt(elapsedS);
  const liveActual =
    measuredSpeed && !measuredSpeed.stale && num(measuredSpeed.mps)
      ? measuredSpeed.mps
      : null;

  const yTicks = [0, maxY * 0.25, maxY * 0.5, maxY * 0.75, maxY].map((v) => +v.toFixed(1));
  const xTicks = [0, maxX * 0.25, maxX * 0.5, maxX * 0.75, maxX].map((v) => +v.toFixed(1));

  return (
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
            Approved Target ({PROFILE_MAX_SPEED_MPS} m/s peak)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-5 border-t-2 border-emerald-400" />
            Measured Hall 1 (gaps = stale telemetry)
          </span>
          {TOLERANCE_MPS && (
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-3 h-3 bg-amber-400/25 border border-amber-400/50" />
              Tolerance (+/- {TOLERANCE_MPS} m/s)
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------- Sensor Health view (SR.7.1 / 7.3 / 7.4) ----------------
function SensorHealthView({
  sensors = {},
  sensorExtrema = {},
  extremaSinceMs,
  onResetExtrema,
  commLost = false,
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  const rows = SENSOR_GROUPS.flatMap((group) =>
    group.sensors.flatMap((def) => {
      if (def.name === "IMU Sensor 1") {
        return AXES.map((axis) => ({
          slave: group.slave,
          name: `IMU ${axis}`,
          unit: "",
        }));
      }
      return [
        {
          slave: group.slave,
          name: def.name,
          unit: def.name === "Hall Sensor 1" ? "m/s" : (def.unit ?? ""),
          scale: def.name === "Hall Sensor 1" ? 0.01 : 1,
        },
      ];
    })
  );

  const sinceLabel = extremaSinceMs
    ? new Date(extremaSinceMs).toLocaleTimeString("en-US", { hour12: false })
    : "--:--:--";

  const statusColor = {
    OK: "text-emerald-400",
    WARNING: "text-amber-400",
    FAULT: "text-red-400",
    STALE: "text-amber-300",
    "NO DATA": "text-slate-500",
  };

  return (
    <div className="space-y-4">
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
        <div>
          <div className="text-slate-200 font-bold">
            Interval: Since run start ({sinceLabel})
          </div>
          <div className="text-slate-500 mt-0.5">
            Extrema include only fresh, valid, live telemetry samples (invalid, stale, and simulated samples excluded).
          </div>
        </div>
        <button
          onClick={onResetExtrema}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 hover:border-cyan-500 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset Min/Max (New Run)
        </button>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
        <table className="w-full text-left font-mono text-xs">
          <thead className="border-b border-slate-800 text-slate-400 uppercase text-[11px]">
            <tr>
              <th className="px-4 py-3">Node</th>
              <th className="px-4 py-3">Sensor</th>
              <th className="px-4 py-3">Current</th>
              <th className="px-4 py-3">Observed Min</th>
              <th className="px-4 py-3">Observed Max</th>
              <th className="px-4 py-3">Valid Samples</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {rows.map(({ slave, name, unit, scale = 1 }) => {
              const reading = sensors[name];
              const ext = sensorExtrema[name];
              const bounds = boundsFor(name);

              const isStale =
                Boolean(reading) && (commLost || now - reading.t > STALE_MS);
              const isValid = Boolean(reading) && num(reading.v);
              const isOut = isValid && !isStale && bounds && outside(reading.v, bounds);

              let status = "NO DATA";
              if (isStale) status = "STALE";
              else if (reading && !isValid) status = "FAULT";
              else if (isOut) status = name === "Pressure Sensor 1" ? "WARNING" : "FAULT";
              else if (isValid) status = "OK";

              const fmt = (v) =>
                num(v) ? `${(v * scale).toFixed(2)} ${unit}`.trim() : "--";

              return (
                <tr key={name} className="hover:bg-slate-950/40">
                  <td className="px-4 py-2.5 text-slate-500">{slave}</td>
                  <td className="px-4 py-2.5 text-slate-200 font-semibold">{name}</td>
                  <td className="px-4 py-2.5 text-slate-100">
                    {isValid && !isStale ? fmt(reading.v) : "--"}
                  </td>
                  <td className="px-4 py-2.5 text-cyan-300">
                    {ext ? fmt(ext.min) : "--"}
                  </td>
                  <td className="px-4 py-2.5 text-amber-300">
                    {ext ? fmt(ext.max) : "--"}
                  </td>
                  <td className="px-4 py-2.5 text-slate-400">
                    {ext ? ext.count : 0}
                  </td>
                  <td className={`px-4 py-2.5 font-bold ${statusColor[status]}`}>
                    {status}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------- sub-views ----------------
function TempsView({ temps, history, simulated }) {
  const list = Array.isArray(temps) ? temps : [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs font-mono text-slate-400">
        <span>{simulated ? "SIMULATED TEMPERATURE FEED" : "LIVE TEMPERATURE FEED"}</span>
        <span>
          RTD RANGE: {BOUNDS.rtdTemp.min} to {BOUNDS.rtdTemp.max} °C
        </span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {[0, 1, 2, 3, 4, 5].map((idx) => {
          const val = list[idx];
          const isWarn = val != null && outside(val, BOUNDS.rtdTemp);
          return (
            <div
              key={idx}
              className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col gap-1"
            >
              <div className="flex items-center justify-between text-xs font-mono text-slate-400">
                <span>CH-{idx + 1}</span>
                <span
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: TEMP_COLORS[idx] }}
                />
              </div>
              <div
                className={`font-mono text-2xl font-bold ${
                  isWarn ? "text-red-400" : "text-slate-100"
                }`}
              >
                {num(val) ? `${val.toFixed(1)} °C` : "NO DATA"}
              </div>
            </div>
          );
        })}
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
        <div className="font-mono text-xs text-slate-400 uppercase mb-2">
          Recent History ({history.length} samples)
        </div>
        {history.length === 0 ? (
          <div className="font-mono text-xs text-slate-500">
            No temperature samples recorded yet.
          </div>
        ) : (
          <div className="max-h-64 overflow-y-auto font-mono text-xs space-y-1 text-slate-300">
            {history
              .slice()
              .reverse()
              .slice(0, 30)
              .map((row, idx) => (
                <div
                  key={idx}
                  className="py-1 border-b border-slate-800/60 flex gap-3 flex-wrap"
                >
                  <span className="text-slate-500">#{history.length - idx}</span>
                  {row.map((v, cIdx) => (
                    <span key={cIdx} style={{ color: TEMP_COLORS[cIdx] }}>
                      T{cIdx + 1}: {num(v) ? `${v.toFixed(1)}°C` : "--"}
                    </span>
                  ))}
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

function IntegrityView({ recorder }) {
  const { report, running, analyzeNow, clear } = recorder || {};
  const badgeColor = {
    PASS: "bg-emerald-950 text-emerald-300 border-emerald-600",
    WARN: "bg-amber-950 text-amber-300 border-amber-600",
    FAIL: "bg-red-950 text-red-300 border-red-600",
    "NO RUN": "bg-slate-900 text-slate-400 border-slate-700",
  };

  const verdict = report?.verdict || "NO RUN";

  return (
    <div className="space-y-4">
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 font-mono">
          <span
            className={`px-3 py-1 rounded border text-sm font-bold ${
              badgeColor[verdict] || badgeColor["NO RUN"]
            }`}
          >
            {verdict}
          </span>
          <span className="text-xs text-slate-400">
            {running ? "RUN IN PROGRESS..." : "IDLE"}
          </span>
          {report?.durMs > 0 && (
            <span className="text-xs text-slate-500">
              ({(report.durMs / 1000).toFixed(1)} s · {report.n} samples)
            </span>
          )}
        </div>

        <div className="flex gap-2 font-mono text-xs">
          <button
            onClick={analyzeNow}
            className="px-3 py-1.5 rounded bg-cyan-950 border border-cyan-600 text-cyan-200 hover:bg-cyan-900 cursor-pointer"
          >
            Analyze Now
          </button>
          <button
            onClick={clear}
            className="px-3 py-1.5 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer"
          >
            Reset Buffer
          </button>
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
        {(report?.checks || []).length === 0 ? (
          <div className="font-mono text-xs text-slate-500">
            Complete a motion run or click Analyze Now to inspect telemetry integrity checks.
          </div>
        ) : (
          report.checks.map((chk) => (
            <div
              key={chk.name}
              className="flex items-center justify-between py-2 border-b border-slate-800/70 font-mono text-xs"
            >
              <span className="text-slate-300">{chk.name}</span>
              <div className="flex items-center gap-3">
                <span className="text-slate-400">{chk.value}</span>
                <span
                  className={`px-2 py-0.5 rounded border text-[11px] font-bold ${
                    badgeColor[chk.level] || badgeColor["NO RUN"]
                  }`}
                >
                  {chk.level}
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function ImuView({ imu, simulated }) {
  const m = imu || {};
  const metrics = [
    ["Velocity", num(m.velocity) ? `${m.velocity.toFixed(2)} m/s` : "NO DATA"],
    [
      "Position",
      num(m.position) ? `${m.position.toFixed(2)} m / ${TRACK_LENGTH_M} m` : "NO DATA",
    ],
    ["Accel X (ax)", num(m.ax) ? `${m.ax.toFixed(2)} m/s²` : "NO DATA"],
    ["Accel Y (ay)", num(m.ay) ? `${m.ay.toFixed(2)} m/s²` : "NO DATA"],
    ["Accel Z (az)", num(m.az) ? `${m.az.toFixed(2)} m/s²` : "NO DATA"],
    ...["gx", "gy", "gz"].map((axis) => [
      `Gyro ${axis}`,
      num(m[axis]) ? String(m[axis]) : "NO DATA",
    ]),
    [
      "Roll / Pitch / Yaw",
      ["roll", "pitch", "yaw"]
        .map((key) => (num(m[key]) ? `${m[key]}°` : "NO DATA"))
        .join(" / "),
    ],
  ];

  return (
    <div className="space-y-4">
      <div className="text-xs font-mono text-slate-400">
        {simulated ? "SIMULATED IMU FEED" : "LIVE IMU FEED"}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {metrics.map(([label, value]) => (
          <div key={label} className="bg-slate-900 border border-slate-800 rounded-xl p-4">
            <div className="font-mono text-xs text-slate-400 uppercase">{label}</div>
            <div className="font-mono text-xl text-slate-100 mt-1">{value}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EventsView({ events, onClearLog, onDownloadLog, dataRate }) {
  const [severityFilter, setSeverityFilter] = useState("ALL");
  const list = Array.isArray(events) ? events : [];

  const filtered =
    severityFilter === "ALL"
      ? list
      : list.filter((e) => (e.severity || "").toUpperCase() === severityFilter);

  const sevBadge = (sev) => {
    switch ((sev || "").toLowerCase()) {
      case "critical":
        return "bg-red-950 text-red-300 border-red-600";
      case "error":
        return "bg-rose-950 text-rose-300 border-rose-700";
      case "warning":
        return "bg-amber-950 text-amber-300 border-amber-600";
      default:
        return "bg-cyan-950 text-cyan-300 border-cyan-700";
    }
  };

  const formatTime = (t) => {
    if (!t) return "--:--:--";
    const d = new Date(t);
    return Number.isNaN(d.getTime())
      ? String(t)
      : d.toLocaleTimeString("en-US", { hour12: false });
  };

  return (
    <div className="space-y-4">
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          {["ALL", "CRITICAL", "ERROR", "WARNING", "INFO"].map((lvl) => (
            <button
              key={lvl}
              onClick={() => setSeverityFilter(lvl)}
              className={`px-2.5 py-1 rounded border cursor-pointer ${
                severityFilter === lvl
                  ? "bg-cyan-950 border-cyan-500 text-cyan-200 font-bold"
                  : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {lvl}
            </button>
          ))}
          {dataRate && typeof dataRate.hz === "number" && (
            <span className="text-slate-500 ml-2">
              Bridge rate: {dataRate.hz.toFixed(1)} Hz
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono text-xs">
          {typeof onDownloadLog === "function" && (
            <button
              onClick={onDownloadLog}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          )}
          {typeof onClearLog === "function" && (
            <button
              onClick={onClearLog}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-red-950/60 border border-red-800 text-red-300 hover:bg-red-950 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Log
            </button>
          )}
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
        {filtered.length === 0 ? (
          <div className="font-mono text-xs text-slate-500 py-6 text-center">
            No events recorded for this filter.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 font-mono text-xs">
            {filtered.map((ev, idx) => (
              <div key={ev.id ?? idx} className="py-2.5 flex flex-wrap items-center gap-3">
                <span className="text-slate-500">{formatTime(ev.t ?? ev.timestamp)}</span>
                <span
                  className={`px-2 py-0.5 rounded border text-[11px] uppercase font-bold ${sevBadge(
                    ev.severity
                  )}`}
                >
                  {ev.severity || "info"}
                </span>
                <span className="text-cyan-400 font-semibold">{ev.source || "System"}</span>
                <span className="text-slate-200 flex-1">{ev.cause || ev.message || ""}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------- main page wrapper ----------------
export default function DiagnosticsPage({
  page,
  data,
  recorder,
  onNavigate,
  events = [],
  onClearLog,
  onDownloadLog,
  dataRate,
  sensors = {},
  sensorExtrema = {},
  extremaSinceMs,
  onResetExtrema,
  commLost = false,
  measuredSpeed,
  telemetry,
}) {
  const navItems = [
    { id: "motion", label: "Motion Profile", Icon: TrendingUp },
    { id: "health", label: "Sensor Health", Icon: Activity },
    { id: "temps", label: "Temperatures", Icon: Thermometer },
    { id: "integrity", label: "Integrity", Icon: ShieldCheck },
    { id: "imu", label: "IMU", Icon: Navigation },
    { id: "events", label: `Event Log (${events.length})`, Icon: ClipboardList },
  ];

  const renderContent = () => {
    switch (page) {
      case "motion":
        return (
          <MotionProfileView
            measuredSpeed={measuredSpeed}
            telemetry={telemetry}
            sensors={sensors}
          />
        );
      case "health":
        return (
          <SensorHealthView
            sensors={sensors}
            sensorExtrema={sensorExtrema}
            extremaSinceMs={extremaSinceMs}
            onResetExtrema={onResetExtrema}
            commLost={commLost}
          />
        );
      case "temps":
        return (
          <TempsView
            temps={data?.temps}
            history={recorder?.history || []}
            simulated={data?.tempsSimulated}
          />
        );
      case "integrity":
        return <IntegrityView recorder={recorder} />;
      case "imu":
        return <ImuView imu={data?.imu} simulated={data?.imuSimulated} />;
      case "events":
      default:
        return (
          <EventsView
            events={events}
            onClearLog={onClearLog}
            onDownloadLog={onDownloadLog}
            dataRate={dataRate}
          />
        );
    }
  };

  return (
    <div className="min-h-screen w-full bg-slate-950 text-slate-100 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 border border-slate-800 rounded-xl px-5 py-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => onNavigate && onNavigate("main")}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs font-mono text-slate-200 hover:border-cyan-500 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 text-cyan-400" />
            Control Center
          </button>
          <span className="font-mono text-sm uppercase tracking-wider text-slate-300">
            Diagnostics / {page || "motion"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {navItems.map(({ id, label, Icon }) => {
            const active = page === id;
            return (
              <button
                key={id}
                onClick={() => onNavigate && onNavigate(id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border font-mono text-xs cursor-pointer ${
                  active
                    ? "bg-cyan-950 border-cyan-500 text-cyan-200 font-bold"
                    : "bg-slate-950/60 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            );
          })}
          <ThemeToggle />
        </div>
      </div>

      {renderContent()}
    </div>
  );
}