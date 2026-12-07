import { useEffect, useState } from "react";
import { AXES, boundsFor, outside } from "./criticalSignalBounds";

const STALE_MS = 3000;
const rtd = (i) => ({ name: `RTD Sensor ${i}`, unit: "°C" });
const lidar = (i) => ({ name: `LiDAR Sensor ${i}`, unit: "m" });
export const SENSOR_GROUPS = [
  { slave: "Slave 1", sensors: [rtd(1), rtd(2), { name: "Hall Sensor 1" }, { name: "IMU Sensor 1" }] },
  { slave: "Slave 2", sensors: [rtd(6)] },
  { slave: "Slave 3", sensors: [lidar(1), rtd(3), rtd(4), { name: "Pressure Sensor 1", unit: "kPa" }] },
  { slave: "Slave 4", sensors: [lidar(2), { name: "Hall Sensor 2" }, rtd(5)] },
];

const colors = {
  OK: "text-emerald-400", FAULT: "text-red-400",
  WARNING: "text-amber-400", "NO DATA": "text-slate-500",
};

function evaluate(signal, reading, now) {
  if (!reading) return { status: "NO DATA", reason: "Awaiting first reading" };
  const bounds = boundsFor(signal);
  if (!Number.isFinite(reading.v) || (bounds && outside(reading.v, bounds))) {
    return {
      status: signal === "Pressure Sensor 1" ? "WARNING" : "FAULT",
      reason: Number.isFinite(reading.v) ? `Outside ${bounds.min} to ${bounds.max}` : "Invalid value",
    };
  }
  if (now - reading.t > STALE_MS) return { status: "FAULT", reason: "No recent update" };
  return { status: "OK", reason: "" };
}

function card(def, sensors, now) {
  if (def.name === "IMU Sensor 1") {
    const axes = AXES.filter((axis) => sensors[`IMU ${axis}`]);
    const details = axes.map((axis) => {
      const reading = sensors[`IMU ${axis}`];
      return { axis, value: reading.v, ...evaluate(`IMU ${axis}`, reading, now) };
    });
    const fault = details.find((d) => d.status === "FAULT");
    return {
      name: def.name, status: fault ? "FAULT" : axes.length ? "OK" : "NO DATA",
      reason: fault ? `${fault.axis}: ${fault.reason}` : "Reported IMU axes",
      value: details.map((d) => `${d.axis} ${d.value}`).join(" · ") || "--",
    };
  }
  const reading = sensors[def.name];
  return {
    name: def.name, ...evaluate(def.name, reading, now),
    value: Number.isFinite(reading?.v) ? `${reading.v.toFixed(1)} ${def.unit ?? ""}` : "--",
  };
}

export default function SensorPanel({ sensors = {} }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const cards = SENSOR_GROUPS.flatMap((group) => group.sensors.map((def) => card(def, sensors, now)));
  return (
    <div className="flex flex-col gap-2 font-mono text-[11px]">
      <div className="flex gap-3">
        {Object.keys(colors).map((status) => (
          <span key={status} className={colors[status]}>
            {cards.filter((item) => item.status === status).length} {status}
          </span>
        ))}
        <span className="ml-auto text-slate-400">LIVE</span>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-1.5">
        {cards.map(({ name, value, status, reason }) => (
          <div key={name} title={reason} className="rounded-md border border-slate-800 bg-slate-950/50 px-2 py-1.5">
            <div className="flex justify-between gap-2">
              <span>{name}</span><strong className={colors[status]}>{status}</strong>
            </div>
            <span className="text-slate-300">{value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
