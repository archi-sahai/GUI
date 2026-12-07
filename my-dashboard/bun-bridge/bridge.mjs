import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { WebSocketServer } from "ws";

const SERIAL_PORT = "COM5";
const BAUD_RATE = 115200;
const WS_PORT = 4000;
const LV_TIMEOUT_MS = 6000;
const ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

const piped = process.argv.includes("--stdin");

const bmsState = {
  packVoltage: 0,
  packCurrent: 0,
  maxCellVoltage: 0,
  minCellVoltage: 0,
  maxCellTemp: 0,
  minCellTemp: 0,
  bmsStatus: "NO DATA",
  channelLiveOn: false,
  soc: undefined,
  faultFlags: [],
};

const lvState = {};
let gotData = false;
let lvSeen = false;
let lvLastSeen = 0;
let port = null;

// In --stdin mode, ESP-IDF owns COM5 and sends monitor lines here.
if (piped) {
  console.log("Reading ESP-IDF monitor output from stdin (telemetry only).");
} else {
  const { SerialPort } = await import("serialport");
  port = new SerialPort({ path: SERIAL_PORT, baudRate: BAUD_RATE });

  port.on("open", () => {
    console.log(`Serial ${SERIAL_PORT} open @ ${BAUD_RATE} baud`);
    port.set({ dtr: false, rts: false }, (error) => {
      if (error) console.error("Serial control lines:", error.message);
    });
  });

  port.on("error", (error) => {
    console.error("Serial error:", error.message);
  });
}

const wss = new WebSocketServer({
  host: "127.0.0.1",
  port: WS_PORT,
  verifyClient: ({ origin }) => !origin || ALLOWED_ORIGINS.includes(origin),
});

wss.on("listening", () => {
  console.log(`WebSocket bridge listening on ws://127.0.0.1:${WS_PORT}`);
});

wss.on("error", (error) => {
  console.error("WebSocket server error:", error.message);
  process.exit(1);
});

function snapshot() {
  return JSON.stringify({ ...bmsState, ...lvState });
}

function broadcast() {
  if (!gotData && !lvSeen) return;

  const message = snapshot();
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(message);
  }
}

wss.on("connection", (ws) => {
  console.log(`Browser connected (${wss.clients.size} total)`);
  if (gotData || lvSeen) ws.send(snapshot());

  ws.on("close", () => {
    console.log(`Browser disconnected (${wss.clients.size} total)`);
  });

  ws.on("message", (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (message?.cmd !== "channel") return;
    if (message.value !== "on" && message.value !== "off") return;

    if (piped) {
      console.warn("Channel command unavailable in ESP-IDF pipe mode.");
      return;
    }

    if (!port?.isOpen) {
      console.warn("Serial port closed. Channel command skipped.");
      return;
    }

    port.write(`${message.value}\r\n`, (error) => {
      if (error) console.error("Channel command failed:", error.message);
    });
  });
});

// HV — TOPBMS
const RE_GRP3 = /\[Grp3\]\s+TotalV=([\d.-]+)V\s+TotalI=([\d.-]+)A\s+TotalP=([\d.-]+)kW/;
const RE_GRP4 = /\[Grp4\]\s+SOC=([\d.]+)%/;
const RE_GRP6 = /\[Grp6\]\s+status=0x([0-9A-Fa-f]+)\s+ChannelStatus=(ON|OFF)\s+\|\s+flags:\s+overI=(\d)\s+overT=(\d)\s+strErr=(\d)\s+overChg=(\d)\s+overDis=(\d)/;
const RE_GRP7 = /\[Grp7\]\s+Cell1=([\d.]+)V\s+Cell2=([\d.]+)V\s+Cell3=([\d.]+)V/;

// LV — Daly
const RE_PACK = /Pack:\s+([\d.-]+) V\s+([\d.-]+) A\s+SOC\s+([\d.-]+)/;
const RE_CELLS = /Cells:\s+max\s+(\d+) mV.*min\s+(\d+) mV/;
const RE_TEMP = /Temp:\s+max\s+(-?\d+) C\s+min\s+(-?\d+) C/;
const RE_FAULT_NONE = /Faults: none/;
const RE_FAULT_SET = /FAULT flags/;

const lines = createInterface({
  input: port ?? process.stdin,
  crlfDelay: Infinity,
});

lines.on("line", (rawLine) => {
  const line = stripVTControlCharacters(rawLine);
  console.log("RAW:", line);

  let changed = false;
  let match = RE_PACK.exec(line);

  if (match) {
    lvState.lvpackVoltage = Number(match[1]);
    lvState.lvpackCurrent = Number(match[2]);
    lvState.lvsoc = Number(match[3]);

    if (!lvState.lvBmsStatus || lvState.lvBmsStatus === "NO DATA") {
      lvState.lvBmsStatus = "OK";
      lvState.lvfaultFlags = [];
    }

    lvSeen = true;
    lvLastSeen = Date.now();
    changed = true;
  }

  match = RE_CELLS.exec(line);
  if (match) {
    lvState.lvmaxCellVoltage = Number(match[1]) / 1000;
    lvState.lvminCellVoltage = Number(match[2]) / 1000;
    changed = true;
  }

  match = RE_TEMP.exec(line);
  if (match) {
    lvState.lvmaxCellTemp = Number(match[1]);
    lvState.lvminCellTemp = Number(match[2]);
    changed = true;
  }

  if (RE_FAULT_NONE.test(line)) {
    lvState.lvBmsStatus = "OK";
    lvState.lvfaultFlags = [];
    changed = true;
  } else if (RE_FAULT_SET.test(line)) {
    lvState.lvBmsStatus = "FAULT";
    lvState.lvfaultFlags = ["BMS FAULT"];
    changed = true;
  }

  match = RE_GRP3.exec(line);
  if (match) {
    bmsState.packVoltage = Number(match[1]);
    bmsState.packCurrent = Number(match[2]);
    gotData = true;
    changed = true;
  }

  match = RE_GRP4.exec(line);
  if (match) {
    bmsState.soc = Number(match[1]);
    gotData = true;
    changed = true;
  }

  match = RE_GRP6.exec(line);
  if (match) {
    const [, , channel, overI, overT, strErr, overChg, overDis] = match;

    bmsState.channelLiveOn = channel === "ON";
    bmsState.faultFlags = [
      overI === "1" && "OVERCURRENT",
      overT === "1" && "OVERTEMP",
      strErr === "1" && "STRING ERROR",
      overChg === "1" && "OVERCHARGE",
      overDis === "1" && "OVERDISCHARGE",
    ].filter(Boolean);

    bmsState.bmsStatus = bmsState.faultFlags.length ? "FAULT" : "OK";
    gotData = true;
    changed = true;
  }

  match = RE_GRP7.exec(line);
  if (match) {
    const cells = match.slice(1, 4).map(Number);
    bmsState.maxCellVoltage = Math.max(...cells);
    bmsState.minCellVoltage = Math.min(...cells);
    gotData = true;
    changed = true;
  }

  if (changed) broadcast();
});

setInterval(() => {
  if (!lvSeen || lvState.lvBmsStatus === "NO DATA") return;
  if (Date.now() - lvLastSeen <= LV_TIMEOUT_MS) return;

  Object.assign(lvState, {
    lvBmsStatus: "NO DATA",
    lvsoc: 0,
    lvpackVoltage: 0,
    lvpackCurrent: 0,
    lvmaxCellVoltage: 0,
    lvminCellVoltage: 0,
    lvmaxCellTemp: 0,
    lvminCellTemp: 0,
    lvfaultFlags: [],
  });

  broadcast();
}, 1000);

if (piped) {
  lines.once("close", () => {
    console.error("ESP-IDF input ended. Stopping the bridge.");
    process.exit(0);
  });
}