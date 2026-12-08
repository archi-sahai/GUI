import { useEffect, useState } from "react";
import { AXES, boundsFor, outside } from "./criticalSignalBounds";

const STALE_MS = 3000;
const rtd = (i) => ({ name: `RTD Sensor ${i}`, unit: "°C" });
const lidar = (i) => ({ name: `LiDAR Sensor ${i}`, unit: "m" });

export const SENSOR_GROUPS = [
  {
    slave: "Slave 1",
    sensors: [rtd(1), rtd(2), { name: "Hall Sensor 1" }, { name: "IMU Sensor 1" }],
  },
  { slave: "Slave 2", sensors: [rtd(6)] },
  {
    slave: "Slave 3",
    sensors: [lidar(1), rtd(3), rtd(4), { name: "Pressure Sensor 1", unit: "kPa" }],
  },
  { slave: "Slave 4", sensors: [lidar(2), { name: "Hall Sensor 2" }, rtd(5)] },
];

const colors = {
  OK: "text-emerald-400",
  FAULT: "text-red-400",
  WARNING: "text-amber-400",
  STALE: "text-amber-300",
  "NO DATA": "text-slate-500",
};

function evaluate(signal, reading, now, commLost) {
  if (!reading) return { status: "NO DATA", reason: "Awaiting first reading" };
  if (commLost || now - reading.t > STALE_MS) {
    return {
      status: "STALE",
      reason: commLost
        ? "Communication lost — reading stale"
        : `No update for ${((now - reading.t) / 1000).toFixed(1)} s`,
    };
  }
  const bounds = boundsFor(signal);
  if (!Number.isFinite(reading.v) || (bounds && outside(reading.v, bounds))) {
    return {
      status: signal === "Pressure Sensor 1" ? "WARNING" : "FAULT",
      reason: Number.isFinite(reading.v)
        ? `Outside ${bounds.min} to ${bounds.max}`
        : "Invalid value",
    };
  }
  return { status: "OK", reason: "" };
}

function card(def, sensors, now, commLost) {
  if (def.name === "IMU Sensor 1") {
    const axes = AXES.filter((axis) => sensors[`IMU ${axis}`]);
    const details = axes.map((axis) => {
      const reading = sensors[`IMU ${axis}`];
      return { axis, value: reading.v, ...evaluate(`IMU ${axis}`, reading, now, commLost) };
    });
    const fault = details.find((d) => d.status === "FAULT");
    const stale = details.find((d) => d.status === "STALE");
    return {
      name: def.name,
      status: fault ? "FAULT" : stale ? "STALE" : axes.length ? "OK" : "NO DATA",
      reason: fault
        ? `${fault.axis}: ${fault.reason}`
        : stale
          ? `${stale.axis}: ${stale.reason}`
          : "Reported IMU axes",
      value: details.map((d) => `${d.axis} ${d.value}`).join(" · ") || "--",
    };
  }
  const reading = sensors[def.name];
  return {
    name: def.name,
    ...evaluate(def.name, reading, now, commLost),
    value: Number.isFinite(reading?.v) ? `${reading.v.toFixed(1)} ${def.unit ?? ""}` : "--",
  };
}

export default function SensorPanel({ sensors = {}, commLost = false, streamStats = {} }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  const cards = SENSOR_GROUPS.flatMap((group) =>
    group.sensors.map((def) => card(def, sensors, now, commLost))
  );

  const sensorHz = streamStats.sensorsHz ?? 0;
  const bmsHz = streamStats.bmsHz ?? 0;
  const hallHz = streamStats.hall1Hz ?? 0;
  const meets2Hz = !commLost && sensorHz >= 2;

  const rateBadge = commLost
    ? { text: "STALE · NO LIVE STREAM", cls: "text-red-400" }
    : meets2Hz
      ? { text: `LIVE · ${sensorHz.toFixed(1)} Hz (≥2 Hz OK)`, cls: "text-emerald-400" }
      : { text: `LOW RATE · ${sensorHz.toFixed(1)} Hz (<2 Hz)`, cls: "text-amber-400" };

  return (
    <div className="flex flex-col gap-2 font-mono text-[11px]">
      <div className="flex flex-wrap items-center gap-3">
        {Object.keys(colors).map((status) => (
          <span key={status} className={colors[status]}>
            {cards.filter((item) => item.status === status).length} {status}
          </span>
        ))}
        <span className="ml-auto flex items-center gap-3">
          <span className="text-slate-500">
            BMS {bmsHz.toFixed(1)} Hz · Hall 1 {hallHz.toFixed(1)} Hz
          </span>
          <span className={`font-bold ${rateBadge.cls}`}>{rateBadge.text}</span>
        </span>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-1.5">
        {cards.map(({ name, value, status, reason }) => (
          <div
            key={name}
            title={reason}
            className={`rounded-md border px-2 py-1.5 ${
              status === "STALE"
                ? "border-amber-500/40 bg-amber-950/20 opacity-75"
                : "border-slate-800 bg-slate-950/50"
            }`}
          >
            <div className="flex justify-between gap-2">
              <span>{name}</span>
              <strong className={colors[status]}>{status}</strong>
            </div>
            <span className="text-slate-300">{value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}