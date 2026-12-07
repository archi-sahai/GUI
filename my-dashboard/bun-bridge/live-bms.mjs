import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { WebSocketServer } from "ws";

const SERIAL_PORT = "COM5";
const WS_PORT = 4000;
const ALLOWED_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
const DEBUG_RAW = true;
const LV_TIMEOUT_MS = 6000;

const bmsState = {
  packVoltage: 0,
  packCurrent: 0,
  maxCellVoltage: 0,
  minCellVoltage: 0,
  maxCellTemp: 0,
  minCellTemp: 0,
  bmsStatus: "NO DATA",
  channelLiveOn: null,
  soc: undefined,
  faultFlags: [],
};
let gotData = false;

const lvState = {};
let lvSeen = false;
let lvLastSeen = 0;

const python = String.raw`
import sys
import threading
import serial

port_name = sys.argv[1]
with serial.Serial(port=None, baudrate=115200, timeout=0.2, write_timeout=1) as esp:
    esp.port = port_name
    esp.dtr = False
    esp.rts = False
    esp.open()
    print("Serial open: " + port_name, file=sys.stderr, flush=True)
    stopped = threading.Event()

    def write_commands():
        try:
            for line in sys.stdin.buffer:
                command = line.strip()
                if command in (b"on", b"off"):
                    data = command + b"\r\n"
                    if esp.write(data) != len(data):
                        raise IOError("Incomplete serial write")
                    print("Serial wrote: " + command.decode(), file=sys.stderr, flush=True)
        finally:
            stopped.set()

    threading.Thread(target=write_commands, daemon=True).start()
    while not stopped.is_set():
        data = esp.read(esp.in_waiting or 1)
        if data:
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
`;

const device = spawn("python", ["-u", "-c", python, SERIAL_PORT], {
  stdio: ["pipe", "pipe", "inherit"],
});

device.on("error", (error) => {
  console.error("Python startup failed:", error.message);
  process.exit(1);
});

device.on("exit", (code) => {
  console.error("Serial reader stopped.");
  process.exit(code ?? 1);
});

device.stdin.on("error", (error) => {
  console.error("Command pipe:", error.message);
});

const lines = createInterface({ input: device.stdout, crlfDelay: Infinity });

const RE_GRP3 = /\[Grp3\]\s+TotalV=([\d.-]+)V\s+TotalI=([\d.-]+)A\s+TotalP=([\d.-]+)kW/;
const RE_GRP4 = /\[Grp4\] SOC=([\d.]+)%/;
const RE_GRP6 = /\[Grp6\]\s+status=0x([0-9A-Fa-f]+)\s+ChannelStatus=(ON|OFF)\s+\|\s+flags:\s+overI=(\d)\s+overT=(\d)\s+strErr=(\d)\s+overChg=(\d)\s+overDis=(\d)/;
const RE_GRP7 = /\[Grp7\]\s+Cell1=([\d.]+)V\s+Cell2=([\d.]+)V\s+Cell3=([\d.]+)V/;

const RE_PACK = /Pack:\s+([\d.-]+) V\s+([\d.-]+) A\s+SOC\s+([\d.-]+)/;
const RE_CELLS = /Cells:\s+max\s+(\d+) mV.*min\s+(\d+) mV/;
const RE_TEMP = /Temp:\s+max\s+(-?\d+) C\s+min\s+(-?\d+) C/;
const RE_FAULT_NONE = /Faults: none/;
const RE_FAULT_SET = /FAULT flags/;

lines.on("line", (rawLine) => {
  const line = stripVTControlCharacters(rawLine);
  if (DEBUG_RAW) console.log("RAW:", JSON.stringify(line));
  let changed = false;

  // LV telemetry from Daly.
  let match = RE_PACK.exec(line);
  if (match) {
    Object.assign(lvState, {
      lvpackVoltage: parseFloat(match[1]),
      lvpackCurrent: parseFloat(match[2]),
      lvsoc: parseFloat(match[3]),
    });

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
    lvState.lvmaxCellVoltage = +(parseInt(match[1], 10) / 1000).toFixed(3);
    lvState.lvminCellVoltage = +(parseInt(match[2], 10) / 1000).toFixed(3);
    changed = true;
  }

  match = RE_TEMP.exec(line);
  if (match) {
    lvState.lvmaxCellTemp = parseInt(match[1], 10);
    lvState.lvminCellTemp = parseInt(match[2], 10);
    changed = true;
  }

  if (RE_FAULT_NONE.test(line)) {
    lvState.lvBmsStatus = "OK";
    lvState.lvfaultFlags = [];
    console.log("LV parsed:", JSON.stringify(lvState));
    changed = true;
  } else if (RE_FAULT_SET.test(line)) {
    lvState.lvBmsStatus = "FAULT";
    lvState.lvfaultFlags = ["BMS FAULT"];
    console.log("LV parsed:", JSON.stringify(lvState));
    changed = true;
  }

  // HV telemetry from TOPBMS.
  match = RE_GRP3.exec(line);
  if (match) {
    bmsState.packVoltage = parseFloat(match[1]);
    bmsState.packCurrent = parseFloat(match[2]);
    gotData = true;
    changed = true;
  }

  match = RE_GRP4.exec(line);
  if (match) {
    bmsState.soc = parseFloat(match[1]);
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
    const cells = [match[1], match[2], match[3]].map(parseFloat);
    bmsState.maxCellVoltage = Math.max(...cells);
    bmsState.minCellVoltage = Math.min(...cells);
    gotData = true;
    changed = true;
  }

  if (changed) broadcast();
});

setInterval(() => {
  if (
    lvSeen &&
    Date.now() - lvLastSeen > LV_TIMEOUT_MS &&
    lvState.lvBmsStatus !== "NO DATA"
  ) {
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
  }
}, 1000);

const wss = new WebSocketServer({
  host: "127.0.0.1",
  port: WS_PORT,
  verifyClient: ({ origin }) => !origin || ALLOWED_ORIGINS.includes(origin),
});

const snapshot = () => JSON.stringify({ ...bmsState, ...lvState });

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

    if (
      message?.type === "channel" &&
      message.enabled === undefined &&
      typeof message.channel === "boolean"
    ) {
      message.enabled = message.channel;
    }

    let value;
    if (message?.cmd === "channel") {
      value = message.value;
    } else if (message?.type === "channel" && typeof message.enabled === "boolean") {
      value = message.enabled ? "on" : "off";
    } else {
      console.warn("Unsupported GUI message:", message);
      return;
    }

    if (value !== "on" && value !== "off") {
      console.warn("Invalid channel request:", message);
      return;
    }

    console.log("GUI requested:", value);
    device.stdin.write(value + "\n");
  });
});

console.log(`WebSocket bridge listening on ws://localhost:${WS_PORT}`);