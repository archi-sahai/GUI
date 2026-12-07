import { useState, useRef, useCallback, useEffect } from "react";

// ---------------------------------------------------------------
// EVENT LOG  (SR.8.1 logging, SR.8.5.2 errors with cause + timestamp)
//
// useEventLog()            -> { events, log, clear, downloadCsv }
//   log(severity, source, cause)
//     severity: "info" | "warning" | "error" | "critical"
//
// useConditionLog(log, conds)
//   Logs ONCE when a condition turns active, and once when it clears.
//   conds = [{ key, active, severity, source, cause, clearedCause? }]
//
// useDataRate(data)        -> { hz, ageMs }   (SR.8.5.4: 2 Hz or faster)
//
// The log is kept in the browser's localStorage so it survives a
// refresh. Use "Download CSV" to save it as a file.
// ---------------------------------------------------------------

const MAX_EVENTS = 1000;
const STORAGE_KEY = "loopmit-event-log";

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function useEventLog() {
  const [events, setEvents] = useState(load);
  const idRef = useRef(Date.now());

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(events.slice(-MAX_EVENTS)));
    } catch {
      /* storage unavailable: log still works in memory */
    }
  }, [events]);

  const log = useCallback((severity, source, cause) => {
    const entry = { id: ++idRef.current, t: Date.now(), severity, source, cause };
    setEvents((prev) => [...prev, entry].slice(-MAX_EVENTS));
  }, []);

  const clear = useCallback(() => setEvents([]), []);

  const downloadCsv = useCallback(() => {
    const header = "timestamp,severity,source,cause";
    const rows = events.map((e) =>
      [new Date(e.t).toISOString(), e.severity, e.source, e.cause].map(csvCell).join(",")
    );
    const blob = new Blob([[header, ...rows].join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `loopmit-event-log-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [events]);

  return { events, log, clear, downloadCsv };
}

export function useConditionLog(log, conds) {
  const prev = useRef({});

  useEffect(() => {
    const current = {};
    conds.forEach((c) => {
      current[c.key] = c;
    });

    // Newly active
    Object.values(current).forEach((c) => {
      if (c.active && !prev.current[c.key]?.active) {
        log(c.severity, c.source, c.cause);
      }
    });

    // Cleared (also covers keys that disappeared from the list)
    Object.entries(prev.current).forEach(([key, old]) => {
      if (old.active && !current[key]?.active) {
        log("info", old.source, old.clearedCause || `${old.cause} (cleared)`);
      }
    });

    prev.current = current;
  });
}

export function useDataRate(data) {
  const stamps = useRef([]);
  const [stats, setStats] = useState({ hz: 0, ageMs: null });

  // Every new message from the bridge is one sample
  useEffect(() => {
    if (!data) return;
    stamps.current.push(Date.now());
    if (stamps.current.length > 200) stamps.current.shift();
  }, [data]);

  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      const recent = stamps.current.filter((t) => now - t <= 2000);
      const last = stamps.current[stamps.current.length - 1];
      setStats({
        hz: +(recent.length / 2).toFixed(1),
        ageMs: last ? now - last : null,
      });
    }, 500);
    return () => clearInterval(id);
  }, []);

  return stats;
}