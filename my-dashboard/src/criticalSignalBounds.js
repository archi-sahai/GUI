export const BOUNDS = {
  rtdTemp: { min: -20, max: 120 },
  lidarDistance: { min: 0.2, max: 50 },
  imuAccel: { min: -30, max: 30 },
  imuGyro: { min: -500, max: 500 },
  pressure: { min: 80, max: 120 },
};

export const AXES = ["ax", "ay", "az", "gx", "gy", "gz"];

export function outside(value, { min, max }) {
  return !Number.isFinite(value) || value < min || value > max;
}

export function readSignals(packet = {}, t = Date.now()) {
  const readings = {};
  function add(name, ...values) {
    const value = values.find((v) => v !== undefined);
    if (value !== undefined) readings[name] = { v: value, t };
  }
  for (let i = 1; i <= 6; i++) {
    add(
      `RTD Sensor ${i}`,
      packet.rtdTemps?.[i - 1],
      packet[`rtd${i}`],
      packet[`rtdTemp${i}`],
    );
  }
  for (let i = 1; i <= 2; i++) {
    add(
      `LiDAR Sensor ${i}`,
      packet.lidarDistances?.[i - 1],
      packet[`lidar${i}`],
      packet[`lidarDistance${i}`],
      i === 1 ? packet.lidarDistance : undefined,
    );
    add(`Hall Sensor ${i}`, packet[`hall${i}`]);
  }
  for (const axis of AXES) add(`IMU ${axis}`, packet.imu?.[axis], packet[axis]);
  for (const field of ["roll", "pitch", "yaw", "position", "velocity"]) {
    add(`IMU ${field}`, packet.imu?.[field]);
  }
  add("Pressure Sensor 1", packet.pressure1, packet.pressure);
  return readings;
}

export function boundsFor(signal) {
  if (/^RTD Sensor [1-6]$/.test(signal)) return BOUNDS.rtdTemp;
  if (/^LiDAR Sensor [12]$/.test(signal)) return BOUNDS.lidarDistance;
  if (/^IMU a[xyz]$/.test(signal)) return BOUNDS.imuAccel;
  if (/^IMU g[xyz]$/.test(signal)) return BOUNDS.imuGyro;
  if (signal === "Pressure Sensor 1") return BOUNDS.pressure;
}

export function checkCriticalSignals(
  packet = {},
  readings = readSignals(packet),
) {
  const violations = [];
  const warnings = [];
  for (const [signal, { v: value }] of Object.entries(readings)) {
    const bounds = boundsFor(signal);
    if (!bounds || !outside(value, bounds)) continue;
    const reason = Number.isFinite(value)
      ? `outside ${bounds.min} to ${bounds.max}`
      : "invalid numeric reading";
    const issues = signal === "Pressure Sensor 1" ? warnings : violations;
    issues.push({ signal, value, reason });
  }
  return { ok: violations.length === 0, violations, warnings };
}
