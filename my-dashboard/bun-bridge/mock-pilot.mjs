import { WebSocket, WebSocketServer } from "ws";
import readline from "node:readline";

const WS_PORT = 4000;
const ORIGINS = new Set(["http://localhost:5173", "http://127.0.0.1:5173"]);
const TICK_MS = 250; // 4 Hz telemetry rate

const wss = new WebSocketServer({
  host: "127.0.0.1",
  port: WS_PORT,
  verifyClient: ({ origin }) => !origin || ORIGINS.has(origin),
});

// Simulated pod state
const state = {
  emergencyStop: false,
  emergencyCondition: 0,
  emergencyCause: "",
  masterState: "DEMO",
  hvEnabled: true,
  maintenanceMode: false,
  sdcClosed: true,
  hvCurrentSafe: true,
  brakeRequested: false,
  brakeApplied: false,
  gateOnPermitted: true,
  gateDriverOn: false,
  propulsionStatus: "ENABLED",
  channelLiveOn: true,
  faultInjected: false,
  hall2Count: 1200,
  positionM: 0,
  runStartMs: Date.now(),
};

function emit(packet) {
  const raw = JSON.stringify(packet);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(raw);
    }
  }
}

// 26-second repeating run cycle matching APPROVED_PROFILE (0 -> 10 m/s -> 0)
function computeKinematics(nowMs) {
  if (state.emergencyStop || state.brakeApplied) {
    return { speedMps: 0, accelX: state.brakeApplied ? -4.5 : 0 };
  }

  const cycleS = ((nowMs - state.runStartMs) / 1000) % 26;
  if (cycleS < 5) {
    // ACCEL: 0 -> 10 m/s in 5s (2.0 m/s^2)
    return { speedMps: (cycleS / 5) * 10.0, accelX: 2.0 };
  }
  if (cycleS < 15) {
    // CRUISE: 10 m/s
    return { speedMps: 10.0, accelX: 0.02 };
  }
  if (cycleS < 20) {
    // BRAKING: 10 -> 0 m/s in 5s (-2.0 m/s^2)
    return { speedMps: ((20 - cycleS) / 5) * 10.0, accelX: -2.0 };
  }
  // STOP: 6s dwell at 0 m/s (triggers Integrity auto-analysis after 4s)
  return { speedMps: 0, accelX: 0 };
}

function buildTelemetry(nowMs) {
  const { speedMps, accelX } = computeKinematics(nowMs);
  const dt = TICK_MS / 1000;
  state.positionM = (state.positionM + speedMps * dt) % 1000;
  state.hall2Count += Math.round(speedMps * 12);

  const jitter = (amp) => +((Math.random() - 0.5) * 2 * amp).toFixed(2);
  const loadCurrent = state.gateDriverOn
    ? +(12.5 + speedMps * 6.8 + jitter(0.6)).toFixed(1)
    : +(1.8 + jitter(0.2)).toFixed(1);

  const baseTemp = 31.0 + speedMps * 0.35;

  return {
    communication: {
      telemetryToMaster: true,
      masterToPilot: true,
    },
    subsystemAgeMs: {
      "Electrical SYS": 35 + Math.floor(Math.random() * 25),
      "Propulsion System": 40 + Math.floor(Math.random() * 25),
      "Embedded SYS": 25 + Math.floor(Math.random() * 20),
      "Mech SYS": 45 + Math.floor(Math.random() * 25),
    },

    // System & safety interlocks
    emergencyStop: state.emergencyStop,
    emergencyCondition: state.emergencyCondition,
    emergencyCause: state.emergencyCause,
    masterState: state.masterState,
    hvEnabled: state.hvEnabled,
    maintenanceMode: state.maintenanceMode,
    sdcClosed: state.sdcClosed,
    hvCurrentSafe: state.hvCurrentSafe,
    brakeRequested: state.brakeRequested,
    brakeApplied: state.brakeApplied,
    gateOnPermitted: state.gateOnPermitted,
    gateDriverOn: state.gateDriverOn,
    propulsionStatus: state.propulsionStatus,

    // HV BMS
    soc: 88,
    packVoltage: +(314.2 - loadCurrent * 0.08 + jitter(0.2)).toFixed(1),
    packCurrent: loadCurrent,
    maxCellVoltage: 4.04,
    minCellVoltage: 3.99,
    maxCellTemp: +(baseTemp + 2.4).toFixed(1),
    minCellTemp: +(baseTemp - 0.8).toFixed(1),
    bmsStatus: state.faultInjected ? "FAULT" : "OK",
    faultFlags: state.faultInjected ? ["OVERTEMP_WARN"] : [],
    channelLiveOn: state.channelLiveOn,

    // LV BMS
    lvsoc: 93,
    lvpackVoltage: +(24.6 + jitter(0.05)).toFixed(2),
    lvpackCurrent: +(2.1 + jitter(0.1)).toFixed(2),
    lvmaxCellVoltage: 4.11,
    lvminCellVoltage: 4.08,
    lvmaxCellTemp: 28.4,
    lvminCellTemp: 27.1,
    lvBmsStatus: "OK",
    lvfaultFlags: [],

    // Sensors (Hall 1 in cm/s -> GUI divides by 100 for m/s)
    hall1: +(speedMps * 100 + jitter(4)).toFixed(1),
    hall2: state.hall2Count,
    rtd1: +(baseTemp + 0.4 + jitter(0.25)).toFixed(2),
    rtd2: +(baseTemp + 1.1 + jitter(0.25)).toFixed(2),
    rtd3: +(baseTemp - 0.3 + jitter(0.25)).toFixed(2),
    rtd4: +(baseTemp + 0.8 + jitter(0.25)).toFixed(2),
    rtd5: +(baseTemp + 1.9 + jitter(0.25)).toFixed(2),
    rtd6: +(baseTemp + 0.1 + jitter(0.25)).toFixed(2),
    lidar1: +(1.85 + jitter(0.02)).toFixed(2),
    lidar2: +(1.92 + jitter(0.02)).toFixed(2),
    pressure1: state.faultInjected ? 145.0 : +(101.4 + jitter(0.4)).toFixed(1),

    // IMU
    imu: {
      ax: +(accelX + jitter(0.05)).toFixed(2),
      ay: jitter(0.03),
      az: +(9.81 + jitter(0.04)).toFixed(2),
      gx: jitter(0.4),
      gy: jitter(0.3),
      gz: jitter(0.5),
      roll: jitter(0.2),
      pitch: +(0.4 + jitter(0.1)).toFixed(2),
      yaw: +(12.5 + jitter(0.2)).toFixed(2),
      velocity: +speedMps.toFixed(2),
      position: +state.positionM.toFixed(2),
    },

    // Subsystem latencies
    elecLatencyMs: 18,
    propulsionLatencyMs: 24,
    embeddedLatencyMs: 15,
    mechLatencyMs: 29,
    systemFaults: state.faultInjected ? [{ system: "Electrical SYS" }] : [],
  };
}

// Handle incoming GUI commands
wss.on("connection", (ws) => {
  console.log("GUI connected to dummy Pilot simulator");
  const initial = buildTelemetry(Date.now());
  ws.send(JSON.stringify({ v: 2, type: "telemetry", data: initial, guiData: initial }));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg?.v !== 2 || msg?.type !== "command") return;

    const { commandId, command, value } = msg;
    console.log(`Command received: ${command}`, value ?? "", commandId);

    // 1. Master receipt ACK (~30 ms RTT)
    setTimeout(() => {
      emit({
        v: 2,
        type: "commandAck",
        source: "MASTER",
        commandId,
        command,
        status: "RECEIVED",
      });
    }, 30);

    // 2. Execute or reject (~75 ms total)
    setTimeout(() => {
      if (command === "ESTOP") {
        state.emergencyStop = true;
        state.emergencyCondition = 5;
        state.emergencyCause = "GUI_ESTOP";
        state.masterState = "EMERGENCY";
        state.brakeRequested = true;
        state.brakeApplied = true;
        state.gateOnPermitted = false;
        state.gateDriverOn = false;
        state.propulsionStatus = "DISABLED";

        emit({
          v: 2,
          type: "commandAck",
          source: "MASTER",
          commandId,
          command,
          status: "EXECUTED",
        });
      } else if (command === "GATE_RELAY") {
        if (value === true && (state.emergencyStop || state.brakeApplied || !state.gateOnPermitted)) {
          emit({
            v: 2,
            type: "commandAck",
            source: "MASTER",
            commandId,
            command,
            status: "REJECTED",
            reason: "EBS_OR_EMERGENCY_INTERLOCK",
          });
          return;
        }
        state.gateDriverOn = Boolean(value);
        emit({
          v: 2,
          type: "commandAck",
          source: "MASTER",
          commandId,
          command,
          status: "EXECUTED",
        });
      } else if (command === "HVBMS_CHANNEL") {
        state.channelLiveOn = Boolean(value);
        emit({
          v: 2,
          type: "commandAck",
          source: "MASTER",
          commandId,
          command,
          status: "EXECUTED",
        });
      }
    }, 75);
  });
});

// Stream 4 Hz telemetry
setInterval(() => {
  if (wss.clients.size === 0) return;
  const payload = buildTelemetry(Date.now());
  emit({
    v: 2,
    type: "telemetry",
    data: payload,
    guiData: payload,
  });
}, TICK_MS);

// Interactive terminal controls to test E-stop reset and fault injection
readline.emitKeypressEvents(process.stdin);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on("keypress", (_, key) => {
  if (key?.ctrl && key.name === "c") process.exit(0);
  if (key?.name === "r") {
    Object.assign(state, {
      emergencyStop: false,
      emergencyCondition: 0,
      emergencyCause: "",
      masterState: "DEMO",
      brakeRequested: false,
      brakeApplied: false,
      gateOnPermitted: true,
      propulsionStatus: "ENABLED",
      faultInjected: false,
      runStartMs: Date.now(),
    });
    console.log("[SIM] E-Stop & faults cleared -> DEMO mode");
  } else if (key?.name === "f") {
    state.faultInjected = !state.faultInjected;
    console.log(`[SIM] Fault injection: ${state.faultInjected ? "ON" : "OFF"}`);
  }
});

console.log(`Dummy Pilot simulator listening on ws://127.0.0.1:${WS_PORT}`);
console.log("Keys: [r] Reset E-Stop / clear faults | [f] Toggle BMS/Pressure fault | [Ctrl+C] Quit");