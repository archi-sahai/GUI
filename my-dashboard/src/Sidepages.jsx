import { BOUNDS, checkCriticalSignals, outside } from "./criticalSignalBounds";
import { useState, useEffect, useRef } from "react";
import {
  ArrowLeft,
  Thermometer,
  ShieldCheck,
  Navigation,
  ClipboardList,
  Download,
  Trash2,
} from "lucide-react";
import ThemeToggle from "./ThemeToggle";

// ---------------------------------------------------------------
// Full-page diagnostics: Temps / Integrity / IMU / Events
//
//   useHashPage()      -> [page, setPage] ("main" | "temps" | "integrity" | "imu" | "events")
//   useSideRecorder()  -> { history, report, running, analyzeNow, clear }
//   <DiagnosticsPage page=... data=... recorder=... onNavigate=... events=... />
// ---------------------------------------------------------------

export const PAGES = ["temps", "integrity", "imu", "events"];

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

const num = (v) => typeof v === "number" && Number.isFinite(v);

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
    if (!m || ![m.ax, m.ay, m.az, m.velocity, m.position].every(num) || !checkCriticalSignals({ imu: m }).ok) badImu++;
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
      name: "Temp spikes (>5 °C/sample)",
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

// ---------------- sub-views ----------------
function TempsView({ temps, history, simulated }) {
  const list = Array.isArray(temps) ? temps : [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs font-mono text-slate-400">
        <span>{simulated ? "SIMULATED TEMPERATURE FEED" : "LIVE TEMPERATURE FEED"}</span>
        <span>RTD RANGE: {BOUNDS.rtdTemp.min} to {BOUNDS.rtdTemp.max} °C</span>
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
          <div className="font-mono text-xs text-slate-500">No temperature samples recorded yet.</div>
        ) : (
          <div className="max-h-64 overflow-y-auto font-mono text-xs space-y-1 text-slate-300">
            {history
              .slice()
              .reverse()
              .slice(0, 30)
              .map((row, idx) => (
                <div key={idx} className="py-1 border-b border-slate-800/60 flex gap-3 flex-wrap">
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
    ["Position", num(m.position) ? `${m.position.toFixed(2)} m / ${TRACK_LENGTH_M} m` : "NO DATA"],
    ["Accel X (ax)", num(m.ax) ? `${m.ax.toFixed(2)} m/s²` : "NO DATA"],
    ["Accel Y (ay)", num(m.ay) ? `${m.ay.toFixed(2)} m/s²` : "NO DATA"],
    ["Accel Z (az)", num(m.az) ? `${m.az.toFixed(2)} m/s²` : "NO DATA"],
    ...["gx", "gy", "gz"].map((axis) => [`Gyro ${axis}`, num(m[axis]) ? String(m[axis]) : "NO DATA"]),
    ["Roll / Pitch / Yaw", ["roll", "pitch", "yaw"].map((key) => num(m[key]) ? `${m[key]}°` : "NO DATA").join(" / ")],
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
    return Number.isNaN(d.getTime()) ? String(t) : d.toLocaleTimeString("en-US", { hour12: false });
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
}) {
  const navItems = [
    { id: "temps", label: "Temperatures", Icon: Thermometer },
    { id: "integrity", label: "Integrity", Icon: ShieldCheck },
    { id: "imu", label: "IMU", Icon: Navigation },
    { id: "events", label: `Event Log (${events.length})`, Icon: ClipboardList },
  ];

  const renderContent = () => {
    switch (page) {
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
            Diagnostics / {page || "events"}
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