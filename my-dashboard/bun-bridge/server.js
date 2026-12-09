import { SerialPort } from "serialport";
import { ReadlineParser } from "@serialport/parser-readline";

const SERIAL_PORT = "COM5"; // ESP32 (Silicon Labs CP210x). COM3/COM4 are Bluetooth ports.
const BAUD_RATE = 115200;
const WS_PORT = 4000;

const DEBUG_RAW = true;

// Run with:  bun server.js --demo   to use fake BMS data (no serial port, no BMS needed)
const DEMO = process.argv.includes("--demo");

// In demo mode the data lines would scroll past too fast to read, so hide
// them. Connections, commands and channel changes are still printed.
if (DEMO) {
  const realLog = console.log;
  console.log = (...args) => {
    const line = args.join(" ");
    if (!/RAW:|\[BMS LIVE\]/.test(line)) realLog(...args);
  };
}

// ---------------------------------------------------------------
// LIVE BMS STATE
// ---------------------------------------------------------------
// Every value starts at 0 because we do NOT have BMS data yet.
// Values are changed only when the ESP32 actually sends the
// corresponding BMS group.
//
// Currently received from ESP:
//   GRP3 -> packVoltage, packCurrent
//   GRP6 -> bmsStatus, channelLiveOn, faultFlags
//   GRP7 -> max/min from Cell 1, Cell 2, Cell 3
//
// SOC and temperatures are NOT received by the current ESP code,
// so they remain 0.
// ---------------------------------------------------------------

const bmsState = {
  soc: 0,

  packVoltage: 0,
  packCurrent: 0,

  maxCellVoltage: 0,
  minCellVoltage: 0,

  maxCellTemp: 0,
  minCellTemp: 0,

  bmsStatus: "NO DATA",

  channelLiveOn: false,

  faultFlags: [],

  lastPacketAt: null,
  lastRawLine: "",
};

// Becomes true after at least one valid BMS frame is parsed.
let gotData = false;

let port;

const ts = () => new Date().toISOString();

// ---------------------------------------------------------------
// SERIAL PORT
// ---------------------------------------------------------------

let parser = null;

if (DEMO) {
  console.log(
    `[${ts()}] DEMO MODE: no serial port is opened. Fake BMS lines are generated every 500 ms.`
  );
} else {
  try {
    port = new SerialPort({ path: SERIAL_PORT, baudRate: BAUD_RATE });
  } catch (err) {
    console.error(
      `[${ts()}] Failed to open serial port ${SERIAL_PORT}:`,
      err.message
    );
    process.exit(1);
  }

  parser = port.pipe(
    new ReadlineParser({
      delimiter: "\n",
    })
  );

  port.on("open", () => {
    console.log(`[${ts()}] Serial port ${SERIAL_PORT} open @ ${BAUD_RATE} baud`);

    // The open may have put the ESP32 in download mode.
    // Hold GPIO0 high (DTR off), pulse EN low (RTS on), then release.
    port.set({ dtr: false, rts: true }, () => {
      setTimeout(() => port.set({ dtr: false, rts: false }), 100);
    });
  });

  port.on("error", (err) => {
    console.error(`[${ts()}] Serial error:`, err.message);
  });
}

// ---------------------------------------------------------------
// ESP32 LOG PARSERS
// ---------------------------------------------------------------

const RE_GRP3 =
  /\[Grp3\]\s+TotalV=([\d.-]+)V\s+TotalI=([\d.-]+)A\s+TotalP=([\d.-]+)kW/;

const RE_GRP6 =
  /\[Grp6\]\s+status=0x([0-9A-Fa-f]+)\s+ChannelStatus=(ON|OFF)\s+\|\s+flags:\s+overI=(\d)\s+overT=(\d)\s+strErr=(\d)\s+overChg=(\d)\s+overDis=(\d)/;

const RE_GRP7 =
  /\[Grp7\]\s+Cell1=([\d.]+)V\s+Cell2=([\d.]+)V\s+Cell3=([\d.]+)V/;

// ---------------------------------------------------------------
// SERIAL DATA
// ---------------------------------------------------------------

function handleLine(line) {
  const cleanLine = String(line).trim();
  const packetTime = ts();

  if (DEBUG_RAW) {
    console.log(`[${packetTime}] RAW:`, JSON.stringify(cleanLine));
  }

  let matched = false;

  // -------------------------------------------------------------
  // GROUP 3: Pack voltage + pack current
  // -------------------------------------------------------------
  let m = RE_GRP3.exec(cleanLine);
  if (m) {
    bmsState.packVoltage = parseFloat(m[1]);
    bmsState.packCurrent = parseFloat(m[2]);
    matched = true;

    console.log(
      `[${packetTime}] [BMS LIVE] Pack Voltage=${bmsState.packVoltage}V ` +
        `Pack Current=${bmsState.packCurrent}A`
    );
  }

  // -------------------------------------------------------------
  // GROUP 6: Channel + BMS faults
  // -------------------------------------------------------------
  m = RE_GRP6.exec(cleanLine);
  if (m) {
    const [
      ,
      statusWord,
      channelStatus,
      overI,
      overT,
      strErr,
      overChg,
      overDis,
    ] = m;

    bmsState.channelLiveOn = channelStatus === "ON";
    bmsState.faultFlags = [];

    if (overI === "1") bmsState.faultFlags.push("OVERCURRENT");
    if (overT === "1") bmsState.faultFlags.push("OVERTEMP");
    if (strErr === "1") bmsState.faultFlags.push("STRING ERROR");
    if (overChg === "1") bmsState.faultFlags.push("OVERCHARGE");
    if (overDis === "1") bmsState.faultFlags.push("OVERDISCHARGE");

    bmsState.bmsStatus = bmsState.faultFlags.length > 0 ? "FAULT" : "OK";
    matched = true;

    console.log(
      `[${packetTime}] [BMS LIVE] GRP6 status=0x${statusWord} ` +
        `Channel=${channelStatus} ` +
        `BMS=${bmsState.bmsStatus}`
    );
  }

  // -------------------------------------------------------------
  // GROUP 7: Cell 1, Cell 2, Cell 3
  // -------------------------------------------------------------
  m = RE_GRP7.exec(cleanLine);
  if (m) {
    const cells = [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])];
    bmsState.maxCellVoltage = Math.max(...cells);
    bmsState.minCellVoltage = Math.min(...cells);
    matched = true;

    console.log(
      `[${packetTime}] [BMS LIVE] Cell Max=${bmsState.maxCellVoltage}V ` +
        `Cell Min=${bmsState.minCellVoltage}V`
    );
  }

  // -------------------------------------------------------------
  // BROADCAST
  // -------------------------------------------------------------
  if (matched) {
    bmsState.lastPacketAt = packetTime;
    bmsState.lastRawLine = cleanLine;
    gotData = true;
    broadcast();
  }
}

if (parser) parser.on("data", handleLine);

// ---------------------------------------------------------------
// WEBSOCKET CLIENTS
// ---------------------------------------------------------------

const clients = new Set();

function broadcast() {
  if (!gotData) {
    return;
  }

  const msg = JSON.stringify(bmsState);

  for (const ws of clients) {
    try {
      ws.send(msg);
    } catch (err) {
      console.error(`[${ts()}] WebSocket send error:`, err.message);
    }
  }
}

// ---------------------------------------------------------------
// DEMO MODE (bun server.js --demo)
// Fake ESP32 lines go through the SAME parser as real data, so the
// whole path (parser -> WebSocket -> GUI) can be checked with no BMS.
// ON/OFF commands from the GUI flip the fake channel after 300 ms and
// the next [Grp6] line reports it, like the real ESP32 would.
// SOC and temperatures are filled in here for the demo only; the real
// ESP32 code does not send them yet.
// ---------------------------------------------------------------

let demoChannelOn = false;
let demoGateOn = false;
let demoBrakeApplied = false;
let demoTick = 0;

function startDemo() {
  setInterval(() => {
    console.log(
      `[${ts()}] DEMO running: ${clients.size} browser(s) connected, channel=${demoChannelOn ? "ON" : "OFF"}`
    );
  }, 5000);

  setInterval(() => {
    demoTick += 1;

    const v = 398 + Math.sin(demoTick / 10) * 2;
    const i = 12 + Math.sin(demoTick / 7) * 3;
    const c = (k) => (4.18 + Math.sin(demoTick / (6 + k)) * 0.01).toFixed(3);

    bmsState.soc = +(78 + Math.sin(demoTick / 40) * 2).toFixed(1);
    bmsState.maxCellTemp = 36;
    bmsState.minCellTemp = 31;

    handleLine(
      `[Grp3] TotalV=${v.toFixed(1)}V  TotalI=${i.toFixed(1)}A  TotalP=${((v * i) / 1000).toFixed(1)}kW`
    );
    handleLine(
      `[Grp6] status=0x0100  ChannelStatus=${demoChannelOn ? "ON" : "OFF"} | flags: overI=0 overT=0 strErr=0 overChg=0 overDis=0`
    );
    handleLine(`[Grp7] Cell1=${c(0)}V  Cell2=${c(1)}V  Cell3=${c(2)}V`);
  }, 500);
}

if (DEMO) startDemo();

// ---------------------------------------------------------------
// BUN WEBSOCKET SERVER
// ---------------------------------------------------------------

Bun.serve({
  port: WS_PORT,

  fetch(req, server) {
    if (server.upgrade(req)) {
      return;
    }

    return new Response("BMS bridge running. Connect via ws://host:4000/");
  },

  websocket: {
    open(ws) {
      clients.add(ws);
      console.log(`[${ts()}] Browser connected (${clients.size} total)`);

      // Demo only: a fresh page load starts with brakes released
      if (DEMO) {
        demoBrakeApplied = false;
        bmsState.brakeApplied = false;
      }

      if (gotData) {
        ws.send(JSON.stringify(bmsState));
      }
    },

    close(ws) {
      clients.delete(ws);
      console.log(`[${ts()}] Browser disconnected (${clients.size} total)`);
    },

    message(ws, raw) {
      let msg;

      try {
        msg = JSON.parse(raw);
      } catch {
        console.warn(`[${ts()}] Bad JSON from browser:`, raw);
        return;
      }

      // -----------------------------------------------------------
      // DRIVE (GATE DRIVER) RELAY. GUI sends { type: "gate", enabled }.
      // Interlock: the relay is OFF whenever brakes are applied, so
      // ON is refused while braking.
      // -----------------------------------------------------------
      if (msg.type === "gate" && typeof msg.enabled === "boolean") {
        console.log(`[${ts()}] -> drive relay command: ${msg.enabled ? "on" : "off"}`);

        if (DEMO) {
          if (msg.enabled && demoBrakeApplied) {
            console.log(`[${ts()}] DEMO: drive relay ON REFUSED (brakes applied)`);
          } else {
            demoGateOn = msg.enabled;
            console.log(`[${ts()}] DEMO: drive relay is now ${demoGateOn ? "ON" : "OFF"}`);
          }
          bmsState.gateDriverOn = demoGateOn;
          broadcast();
        } else {
          console.warn(
            `[${ts()}] Drive relay command NOT forwarded: no ESP32 serial command is defined for it yet.`
          );
        }
        return;
      }

      // -----------------------------------------------------------
      // EMERGENCY / BRAKE COMMAND. GUI sends { type: "emergency" }.
      // -----------------------------------------------------------
      if (msg.type === "emergency") {
        console.log(`[${ts()}] -> emergency brake command`);

        if (DEMO) {
          demoBrakeApplied = true;
          demoGateOn = false; // interlock: relay OFF when brakes apply
          bmsState.brakeApplied = true;
          bmsState.gateDriverOn = false;
          console.log(`[${ts()}] DEMO: brakes applied, drive relay forced OFF`);
          broadcast();
        } else {
          console.warn(
            `[${ts()}] Emergency command NOT forwarded: no ESP32 serial command is defined for it yet.`
          );
        }
        return;
      }

      if (msg.cmd === "channel" && (msg.value === "on" || msg.value === "off")) {
        console.log(`[${ts()}] -> ESP32 serial channel command: ${msg.value}`);

        if (DEMO) {
          setTimeout(() => {
            demoChannelOn = msg.value === "on";
            console.log(`[${ts()}] DEMO: fake BMS channel is now ${demoChannelOn ? "ON" : "OFF"}`);
          }, 300);
          return;
        }

        if (port && port.isOpen) {
          port.write(`${msg.value}\r\n`, (err) => {
            if (err) {
              console.error(
                `[${ts()}] Failed to send channel command:`,
                err.message
              );
            }
          });
        } else {
          console.warn(
            `[${ts()}] Serial port is not open. Channel command not sent.`
          );
        }
      }
    },
  },
});

console.log(`[${ts()}] WebSocket bridge listening on ws://localhost:${WS_PORT}`);