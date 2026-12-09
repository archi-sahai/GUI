import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { performance } from "node:perf_hooks";
import { WebSocket, WebSocketServer } from "ws";

const serialPort = process.env.PILOT_PORT || "COM5";
const wsPort = Number(process.env.PILOT_WS_PORT || 4000);
const origins = new Set(["http://localhost:5173", "http://127.0.0.1:5173"]);
const freshMs = 2000;
const ackWaitMs = 3000;
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bool = (v) => typeof v === "boolean";
const nonnegative = (v) => Number.isFinite(v) && v >= 0;
const textList = (v) =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);

// GUI field names are the serial protocol. Pilot sends only new readings.
const rules = new Map();
function fields(names, validate) {
  for (const key of names.split(" ")) rules.set(key, validate);
}
fields(
  "packVoltage packCurrent soc maxCellVoltage minCellVoltage maxCellTemp minCellTemp lvpackVoltage lvpackCurrent lvsoc lvmaxCellVoltage lvminCellVoltage lvmaxCellTemp lvminCellTemp hall1 hall2 lidar1 lidar2 pressure1 rtd1 rtd2 rtd3 rtd4 rtd5 rtd6",
  Number.isFinite,
);
fields(
  "hvEnabled maintenanceMode sdcClosed brakeRequested brakeApplied emergencyStop gateDriverOn channelLiveOn gateOnPermitted",
  bool,
);
fields(
  "bmsStatus lvBmsStatus propulsionStatus emergencyCause masterState",
  (v) => typeof v === "string",
);
fields("faultFlags lvfaultFlags", textList);
fields("emergencyCondition", (v) => Number.isInteger(v) && v >= 0 && v <= 5);
fields("hvCurrentSafe", bool);
fields(
  "elecLatencyMs propulsionLatencyMs embeddedLatencyMs mechLatencyMs",
  nonnegative,
);
fields(
  "systemFaults",
  (v) =>
    Array.isArray(v) &&
    v.every((f) => record(f) && typeof f.system === "string"),
);
const imuFields = new Set(
  "ax ay az gx gy gz roll pitch yaw position velocity".split(" "),
);
fields(
  "imu",
  (v) =>
    record(v) &&
    Object.keys(v).length > 0 &&
    Object.entries(v).every(([k, x]) => imuFields.has(k) && Number.isFinite(x)),
);
fields(
  "communication",
  (v) => record(v) && bool(v.telemetryToMaster) && bool(v.masterToPilot),
);
fields(
  "subsystemAgeMs",
  (v) =>
    record(v) && Object.values(v).every((x) => x === null || nonnegative(x)),
);

const python = String.raw`
import sys, threading
import serial
with serial.Serial(port=None, baudrate=115200, timeout=0.2, write_timeout=1) as esp:
    esp.port = sys.argv[1]
    esp.dtr = False
    esp.rts = False
    esp.open()
    stop = threading.Event()
    def write_commands():
        try:
            for line in sys.stdin.buffer:
                if esp.write(line) != len(line):
                    raise IOError("Incomplete Pilot write")
        finally:
            stop.set()
    threading.Thread(target=write_commands, daemon=True).start()
    print("SERIAL_OPEN", file=sys.stderr, flush=True)
    while not stop.is_set():
        chunk = esp.read(esp.in_waiting or 1)
        if chunk:
            sys.stdout.buffer.write(chunk)
            sys.stdout.buffer.flush()
`;

const server = new WebSocketServer({
  host: "127.0.0.1",
  port: wsPort,
  maxPayload: 8192,
  verifyClient: ({ origin }) => origins.has(origin),
});
let serialReady = false;
let stopping = false;
const seen = new Map();
const pending = new Map();
const recent = new Map();
let stopInhibit = false;
let sawStop = false;
const offline = { telemetryToMaster: false, masterToPilot: false };
let linkExpired = true;

const child = spawn(
  process.env.PILOT_PYTHON || "python",
  ["-u", "-c", python, serialPort],
  { stdio: ["pipe", "pipe", "pipe"] },
);
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  serialReady = false;
  for (const client of server.clients) client.terminate();
  child.stdin.end();
  child.kill();
  server.close();
  process.exitCode = code;
  clearInterval(timer);
}
child.on("error", (err) => {
  console.error(err.message);
  shutdown(1);
});
child.on("exit", (code) => {
  if (!stopping) {
    console.error("Pilot serial reader stopped");
    shutdown(code || 1);
  }
});
child.stdin.on("error", (err) => {
  if (!stopping) {
    console.error(err.message);
    shutdown(1);
  }
});
server.on("error", (err) => {
  console.error(err.message);
  shutdown(1);
});
server.on("listening", () =>
  console.log("GUI WebSocket listening on port", wsPort),
);
createInterface({ input: child.stderr }).on("line", (line) => {
  if (line === "SERIAL_OPEN") {
    serialReady = true;
    console.log("Pilot serial open:", serialPort);
  } else console.error(line);
});

function emit(packet, client) {
  const msg = JSON.stringify(packet);
  for (const c of client ? [client] : server.clients)
    if (c.readyState === WebSocket.OPEN) c.send(msg);
}
function fresh(key) {
  const entry = seen.get(key);
  return entry && performance.now() - entry.time < freshMs
    ? entry.value
    : undefined;
}
function gateAllowed() {
  const comm = fresh("communication");
  return (
    !stopInhibit &&
    comm?.telemetryToMaster &&
    comm?.masterToPilot &&
    fresh("gateOnPermitted") === true &&
    fresh("emergencyStop") === false &&
    fresh("emergencyCondition") === 0 &&
    fresh("brakeRequested") === false &&
    fresh("brakeApplied") === false
  );
}
function acceptTelemetry(data) {
  if (!record(data)) return;
  const now = performance.now();
  for (const key of [
    "communication",
    "gateOnPermitted",
    "emergencyStop",
    "emergencyCondition",
    "brakeRequested",
    "brakeApplied",
  ]) {
    if (!own(data, key)) continue;
    if (rules.get(key)(data[key]))
      seen.set(key, { value: data[key], time: now });
    else seen.delete(key);
  }
  for (const key of batteryFields) {
    if (own(data, key) && rules.get(key)(data[key]))
      seen.set(key, { value: data[key], time: now });
  }
  if (own(data, "communication")) linkExpired = false;
  if (
    stopInhibit &&
    (data.emergencyStop === true ||
      data.brakeApplied === true ||
      data.brakeRequested === true)
  )
    sawStop = true;
  if (
    sawStop &&
    data.emergencyStop === false &&
    data.emergencyCondition === 0 &&
    data.brakeRequested === false &&
    data.brakeApplied === false &&
    data.gateOnPermitted === true
  ) {
    sawStop = false;
    stopInhibit = false;
  }
}
function receiveAck(p) {
  const item = pending.get(p.commandId);
  if (p.reason !== undefined && typeof p.reason !== "string") return;
  if (!item || p.source !== "MASTER" || p.command !== item.command) return;
  if (!["RECEIVED", "EXECUTED", "REJECTED"].includes(p.status)) return;
  if (p.status === "RECEIVED") {
    if (item.received) return;
    item.received = true;
    item.deadline = performance.now() + 10000;
  } else {
    pending.delete(p.commandId);
  }
  emit(p);
}
createInterface({ input: child.stdout, crlfDelay: Infinity }).on(
  "line",
  (line) => {
    const raw = line.trim();
    if (!raw) return;
    if (!raw.startsWith("{")) {
      console.log("Pilot:", raw);
      return;
    }
    let p;
    try {
      p = JSON.parse(raw);
    } catch {
      console.warn("Invalid Pilot JSON");
      return;
    }
    if (p?.v !== 2 || !record(p)) return;
    if (p.type === "commandAck") {
      receiveAck(p);
      return;
    }
    if (p.type === "telemetry") {
      if (!record(p.data)) return;
      if (p.data.simulated !== true) acceptTelemetry(p.data);
      // The viewer receives the whole record. Components consume only typed GUI fields.
      const guiData = Object.fromEntries(
        Object.entries(p.data).filter(([k, v]) => {
          const validate = rules.get(k);
          return validate && validate(v);
        }),
      );
      emit({ ...p, guiData });
    } else {
      // Preserve future Pilot records for inspection without treating them as commands.
      emit({ v: 2, type: "pilotRecord", record: p });
    }
  },
);

const commands = new Set(["ESTOP", "GATE_RELAY", "HVBMS_CHANNEL"]);
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
server.on("connection", (client) => {
  emit(
    {
      v: 2,
      type: "telemetry",
      data: { communication: fresh("communication") ?? offline },
    },
    client,
  );
  client.on("error", (err) => console.warn("Browser connection:", err.message));
  client.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const { commandId, command, value } = record(msg) ? msg : {};
    const reject = (reason) =>
      emit({ v: 2, type: "commandError", commandId, command, reason }, client);
    if (
      msg?.v !== 2 ||
      msg.type !== "command" ||
      !uuid.test(commandId) ||
      !commands.has(command) ||
      (command === "ESTOP" ? value !== undefined : !bool(value))
    ) {
      reject("invalid_command");
      return;
    }
    if (recent.has(commandId)) {
      reject("duplicate_id");
      return;
    }
    if (!serialReady) {
      reject("serial_unavailable");
      return;
    }
    if (command === "GATE_RELAY" && value && !gateAllowed()) {
      reject("gate_interlock");
      return;
    }
    if (command === "ESTOP") {
      stopInhibit = true;
      sawStop = false;
    }
    const packet = { v: 2, type: "command", commandId, command, value };
    recent.set(commandId, performance.now());
    pending.set(commandId, {
      command,
      received: false,
      deadline: performance.now() + ackWaitMs,
    });
    child.stdin.write(JSON.stringify(packet) + "\n");
    console.log("Forwarded", command, value ?? "", commandId);
  });
});
// Drop stale battery fields individually; refreshing SOC does not refresh voltage.
const batteryFields = new Set(
  (
    "packVoltage packCurrent soc maxCellVoltage minCellVoltage maxCellTemp minCellTemp bmsStatus faultFlags channelLiveOn " +
    "lvpackVoltage lvpackCurrent lvsoc lvmaxCellVoltage lvminCellVoltage lvmaxCellTemp lvminCellTemp lvBmsStatus lvfaultFlags"
  ).split(" "),
);
const timer = setInterval(() => {
  const expired = {};
  for (const key of batteryFields) {
    const entry = seen.get(key);
    if (!entry || performance.now() - entry.time < 6000) continue;
    seen.delete(key);
    expired[key] = key.endsWith("Flags")
      ? []
      : key.endsWith("Status")
        ? "NO DATA"
        : null;
  }
  if (Object.keys(expired).length)
    emit({ v: 2, type: "telemetry", data: expired });
  if (!linkExpired && !fresh("communication")) {
    linkExpired = true;
    emit({ v: 2, type: "telemetry", data: { communication: offline } });
  }
  for (const [commandId, item] of pending) {
    if (performance.now() < item.deadline) continue;
    pending.delete(commandId);
    emit({
      v: 2,
      type: "commandTimeout",
      commandId,
      command: item.command,
      stage: item.received ? "EXECUTED" : "RECEIVED",
    });
  }
  for (const [id, t] of recent)
    if (performance.now() - t > 60000) recent.delete(id);
}, 100);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => shutdown(0));
