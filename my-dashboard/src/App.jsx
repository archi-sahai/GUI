import { useState, useEffect, useRef, useMemo } from "react";
import ControlCenter from "./ControlCenter";
import { useSystemState } from "./useSystemState";
import { useBmsSocket } from "./useBmsSocket";
import DiagnosticsPage, { useHashPage, useSideRecorder } from "./Sidepages";
import { SENSOR_GROUPS } from "./Sensorpanel";
import { AXES, boundsFor, outside } from "./criticalSignalBounds";
import { useEventLog, useConditionLog, useDataRate } from "./useEventLog";
import "./theme.css";

const LATENCY_LIMIT_MS = 100;
const STALE_MS = 3000;
const STREAM_WINDOW_MS = 2000;
const LATENCY_KEYS = [
  "estopLatencyMs",
  "elecLatencyMs",
  "propulsionLatencyMs",
  "embeddedLatencyMs",
  "mechLatencyMs",
];

const TRACKED_SIGNALS = SENSOR_GROUPS.flatMap((group) =>
  group.sensors.flatMap((def) =>
    def.name === "IMU Sensor 1"
      ? AXES.map((axis) => ({ name: `IMU ${axis}`, slave: group.slave }))
      : [{ name: def.name, slave: group.slave }]
  )
);

function pruneRate(timestamps, now) {
  const cutoff = now - STREAM_WINDOW_MS;
  while (timestamps.length && timestamps[0] < cutoff) {
    timestamps.shift();
  }
  return +(timestamps.length / (STREAM_WINDOW_MS / 1000)).toFixed(1);
}

function App() {
  const [selectedState, setSelectedState] = useState(null);
  const [brakingInProcess, setBrakingInProcess] = useState(false);

  // E-stop pressed = Emergency Condition 5 (latched).
  // Conditions 1-4 come from telemetry as bmsData.emergencyCondition.
  const [estopLatched, setEstopLatched] = useState(false);

  // Inverter gate driver relay: what the operator last asked for
  const [gateRequested, setGateRequested] = useState(null);

  // Clock for staleness checks and rolling sensor rates
  const [clockNow, setClockNow] = useState(Date.now);
  const sensorTimesRef = useRef([]);
  const hall1TimesRef = useRef([]);
  const lastHall1T = useRef(null);

  // Observed min/max since run start (excluding invalid, stale, and simulated samples)
  const [extremaSinceMs, setExtremaSinceMs] = useState(Date.now);
  const [sensorExtrema, setSensorExtrema] = useState({});

  useEffect(() => {
    const id = setInterval(() => setClockNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  // Event log (SR.8.1 / SR.8.5.2)
  const { events, log, clear: clearLog, downloadCsv } = useEventLog();

  // -------------------------------------------------------------
  // LIVE BMS & COMMAND CONNECTION
  // -------------------------------------------------------------
  const {
    bmsData,
    liveReadings = {},
    commands = {},
    records = [],
    communication = {},
    brakeApplied,
    connected,
    sendChannelCommand,
    sendEmergencyCommand,
    sendGateCommand,
  } = useBmsSocket((result) => {
    const { command, commandId, status, value, latencyMs, reason } = result;
    const detail = [
      command,
      typeof value === "boolean" ? (value ? "ON" : "OFF") : "",
      status,
      reason,
      Number.isFinite(latencyMs) ? latencyMs.toFixed(1) + " ms RTT" : "",
      "ID " + commandId,
    ]
      .filter(Boolean)
      .join(" · ");
    log(
      ["REJECTED", "TIMEOUT", "NOT SENT", "UNCONFIRMED"].includes(status)
        ? "error"
        : "info",
      "Command",
      detail
    );
  });

  // Data refresh rate from the bridge (SR.8.5.4: 2 Hz or faster)
  const dataRate = useDataRate(bmsData);

  // Track sensor & Hall 1 arrival timestamps for stream rate display
  useEffect(() => {
    const now = Date.now();
    if (Object.keys(liveReadings).length > 0) {
      sensorTimesRef.current.push(now);
    }
    const h1 = liveReadings["Hall Sensor 1"];
    if (h1 && h1.t !== lastHall1T.current) {
      lastHall1T.current = h1.t;
      hall1TimesRef.current.push(now);
    }
  }, [liveReadings]);

  const isCommLost =
    !connected ||
    communication?.telemetryToMaster !== true ||
    communication?.masterToPilot !== true ||
    (typeof dataRate?.ageMs === "number" && dataRate.ageMs > STALE_MS);

  const streamStats = {
    overallHz: dataRate?.hz ?? 0,
    sensorsHz: pruneRate(sensorTimesRef.current, clockNow),
    hall1Hz: pruneRate(hall1TimesRef.current, clockNow),
    ageMs: dataRate?.ageMs ?? null,
  };

  // Accumulate observed min/max only from fresh, valid, live readings
  useEffect(() => {
    if (isCommLost) return;
    const now = Date.now();
    setSensorExtrema((prev) => {
      let changed = false;
      const next = { ...prev };

      for (const { name } of TRACKED_SIGNALS) {
        const r = liveReadings[name];
        if (!r || !Number.isFinite(r.v) || now - r.t > STALE_MS) continue;
        const cur = prev[name];
        if (cur && cur.lastT >= r.t) continue;

        changed = true;
        next[name] = cur
          ? {
              min: Math.min(cur.min, r.v),
              max: Math.max(cur.max, r.v),
              count: cur.count + 1,
              lastT: r.t,
            }
          : {
              min: r.v,
              max: r.v,
              count: 1,
              lastT: r.t,
            };
      }

      return changed ? next : prev;
    });
  }, [liveReadings, isCommLost]);

  const handleResetExtrema = () => {
    setSensorExtrema({});
    setExtremaSinceMs(Date.now());
  };

  // -------------------------------------------------------------
  // INITIAL SYSTEM TELEMETRY
  // -------------------------------------------------------------
  const [rawTelemetry, setRawTelemetry] = useState({
    emergencyStop: false,
    hvEnabled: null,
    maintenanceMode: false,
    sdcClosed: null,
    ebsDeployed: null,

    // HV BMS DATA
    soc: 0,
    packVoltage: 0,
    packCurrent: 0,
    maxCellVoltage: 0,
    minCellVoltage: 0,
    maxCellTemp: 0,
    minCellTemp: 0,
    bmsStatus: "NO DATA",
    faultFlags: [],
    channelLiveOn: null,

    // LV BATTERY
    lvsoc: 0,
    lvpackVoltage: 0,
    lvpackCurrent: 0,
    lvmaxCellVoltage: 0,
    lvminCellVoltage: 0,
    lvmaxCellTemp: 0,
    lvminCellTemp: 0,
    lvfaultFlags: [],
    lvBmsStatus: "NO DATA",

    // PROPULSION
    propulsionStatus: "NO DATA",

    // LATENCIES
    estopLatencyMs: null,
    elecLatencyMs: null,
    propulsionLatencyMs: null,
    embeddedLatencyMs: null,
    mechLatencyMs: null,

    // COMMUNICATION HEARTBEATS
    links: [],
  });

  // Hall 1 is reported in cm/s -> convert to m/s; mark stale on comm loss or age > 3 s
  const hall1Reading = liveReadings["Hall Sensor 1"];
  const hall1Stale =
    isCommLost ||
    !hall1Reading ||
    !Number.isFinite(hall1Reading.v) ||
    clockNow - hall1Reading.t > STALE_MS;

  const measuredSpeed = {
    mps: hall1Stale ? null : hall1Reading.v / 100,
    rawCmps: hall1Stale ? null : hall1Reading.v,
    stale: hall1Stale,
    hasEverReceived: Boolean(hall1Reading),
    updatedAt: hall1Reading?.t ?? null,
  };

  const sensors = liveReadings;
  const sideData = useMemo(() => {
    const imu = {};
    for (const [name, reading] of Object.entries(sensors)) {
      if (name.startsWith("IMU ")) imu[name.slice(4)] = reading.v;
    }
    const hasImu =
      Object.keys(imu).length > 0 || typeof measuredSpeed.mps === "number";
    return {
      temps: Array.from(
        { length: 6 },
        (_, i) => sensors["RTD Sensor " + (i + 1)]?.v ?? null
      ),
      imu: hasImu
        ? {
            ...imu,
            ax: imu.X ?? imu.ax ?? null,
            ay: imu.Y ?? imu.ay ?? null,
            az: imu.Z ?? imu.az ?? null,
            velocity: measuredSpeed.mps ?? null,
          }
        : null,
      tempsSimulated: false,
      imuSimulated: false,
    };
  }, [sensors, measuredSpeed.mps]);

  const [page, setPage] = useHashPage();
  const recorder = useSideRecorder(sideData, 1000);

  // -------------------------------------------------------------
  // MERGE BMS DATA
  // -------------------------------------------------------------
  const telemetry = useSystemState(
    {
      ...rawTelemetry,
      ...bmsData,
      emergencyStop: estopLatched || bmsData?.emergencyStop === true,
      estopLatencyMs: commands?.ESTOP?.latencyMs ?? null,
    },
    liveReadings
  );

  // Unified brake position label so SafetyStatusPanel and SystemStatus never conflict
  const unifiedEbsPosition =
    brakeApplied || bmsData?.ebsDeployed || rawTelemetry.ebsDeployed
      ? "Deployed"
      : brakingInProcess || bmsData?.brakeRequested
        ? "Deploying..."
        : isCommLost || !bmsData
          ? "Unknown (Stale)"
          : "Retracted";

  const displayedState =
    telemetry.currentState === "EMERGENCY"
      ? "EMERGENCY"
      : selectedState !== null
        ? selectedState
        : telemetry.currentState;

  const lastConfirmedStateRef = useRef("NO DATA");
  if (!isCommLost && bmsData) {
    lastConfirmedStateRef.current = displayedState;
  }
  const lastConfirmedState = lastConfirmedStateRef.current;

  // -------------------------------------------------------------
  // EVENT LOGGING (SR.8.1 / SR.8.5.2)
  // -------------------------------------------------------------
  const telemEmergency = Number(bmsData?.emergencyCondition) || 0;

  const sensorFaultConditions = TRACKED_SIGNALS.map(({ name, slave }) => {
    const reading = liveReadings[name];
    const bounds = boundsFor(name);
    const isStale =
      Boolean(reading) && (isCommLost || clockNow - reading.t > STALE_MS);
    const isInvalid = Boolean(reading) && !Number.isFinite(reading.v);
    const isOutOfRange =
      Boolean(reading) &&
      !isStale &&
      Number.isFinite(reading.v) &&
      Boolean(bounds) &&
      outside(reading.v, bounds);

    const active = isStale || isInvalid || isOutOfRange;
    const isPressureWarning = name === "Pressure Sensor 1" && isOutOfRange;

    let cause = "";
    if (isStale) {
      cause = `Stale reading (no update for ${((clockNow - reading.t) / 1000).toFixed(1)} s)`;
    } else if (isInvalid) {
      cause = "Invalid / non-numeric sensor value";
    } else if (isOutOfRange) {
      cause = `Value ${reading.v.toFixed(2)} outside bounds [${bounds.min}, ${bounds.max}]`;
    }

    return {
      key: `sensor-fault-${name}`,
      active,
      severity: isPressureWarning ? "warning" : "error",
      source: `${slave} / ${name}`,
      cause,
      clearedCause: `${name} recovered within normal bounds`,
    };
  });

  useConditionLog(log, [
    {
      key: "estop",
      active: estopLatched,
      severity: "critical",
      source: "E-stop",
      cause: "Emergency Condition 5: E-stop pressed",
    },
    {
      key: `telem-emergency-${telemEmergency}`,
      active: telemEmergency >= 1 && telemEmergency <= 4,
      severity: "critical",
      source: "Telemetry",
      cause: `Emergency Condition ${telemEmergency} received from telemetry`,
    },
    {
      key: "latency",
      active: !!telemetry.latencyFault,
      severity: "critical",
      source: "Latency",
      cause: `Command latency above ${LATENCY_LIMIT_MS} ms`,
    },
    {
      key: "braking",
      active: brakingInProcess,
      severity: "warning",
      source: "Brakes",
      cause: "E-stop requested, waiting for brake feedback",
      clearedCause:
        "Brake feedback wait ended; see command events and reported brake position",
    },
    {
      key: "hv-bms",
      active: telemetry.bmsStatus === "FAULT",
      severity: "error",
      source: "HV BMS",
      cause: `Fault: ${(telemetry.faultFlags || []).join(", ") || "unknown"}`,
      clearedCause: "HV BMS fault cleared",
    },
    {
      key: "lv-bms",
      active: telemetry.lvBmsStatus === "FAULT",
      severity: "error",
      source: "LV BMS",
      cause: `Fault: ${(telemetry.lvfaultFlags || []).join(", ") || "unknown"}`,
      clearedCause: "LV BMS fault cleared",
    },
    {
      key: "link-pod",
      active: communication?.telemetryToMaster !== true,
      severity: "error",
      source: "Communication",
      cause: "Communication lost with the pod (telemetry to master)",
      clearedCause: "Communication with the pod restored",
    },
    {
      key: "link-master",
      active:
        communication?.telemetryToMaster === true &&
        communication?.masterToPilot !== true,
      severity: "error",
      source: "Communication",
      cause: "Communication lost with the master (master to pilot)",
      clearedCause: "Communication with the master restored",
    },
    {
      key: "telemetry-freshness",
      active: isCommLost && Boolean(bmsData),
      severity: "error",
      source: "Telemetry",
      cause: `Telemetry stale (${streamStats.ageMs ?? "unknown"} ms) - readings marked stale; last confirmed state: ${lastConfirmedState}`,
      clearedCause: "Fresh telemetry resumed - live readings restored",
    },
    ...sensorFaultConditions,
  ]);

  // State changes
  const prevState = useRef(displayedState);
  useEffect(() => {
    if (prevState.current !== displayedState) {
      log("info", "State", `${prevState.current} -> ${displayedState}`);
      prevState.current = displayedState;
    }
  }, [displayedState, log]);

  // -------------------------------------------------------------
  // STATE BUTTON CLICK
  // -------------------------------------------------------------
  const handleStateChange = (state) => {
    setRawTelemetry((prev) => {
      const next = { ...prev };
      LATENCY_KEYS.forEach((k) => {
        if (next[k] > LATENCY_LIMIT_MS) next[k] = 0;
      });
      return next;
    });
    setSelectedState(state);
  };

  // -------------------------------------------------------------
  // EMERGENCY
  // -------------------------------------------------------------
  const handleEmergencyTrigger = () => {
    setEstopLatched(true);
    setRawTelemetry((prev) => ({
      ...prev,
      emergencyStop: true,
    }));
    setSelectedState("EMERGENCY");
    setBrakingInProcess(sendEmergencyCommand());
  };

  useEffect(() => {
    if (brakeApplied) {
      setBrakingInProcess(false);
    }
  }, [brakeApplied]);

  useEffect(() => {
    if (
      ["NOT SENT", "REJECTED", "TIMEOUT", "UNCONFIRMED"].includes(
        commands?.ESTOP?.status
      )
    ) {
      setBrakingInProcess(false);
    }
  }, [commands?.ESTOP]);

  const gateBlocked =
    !communication?.telemetryToMaster ||
    !communication?.masterToPilot ||
    estopLatched ||
    telemetry.currentState === "EMERGENCY" ||
    bmsData?.gateOnPermitted !== true ||
    bmsData?.brakeApplied !== false ||
    bmsData?.brakeRequested !== false;

  const effectivePropulsionStatus =
    gateBlocked || unifiedEbsPosition !== "Retracted"
      ? "DISABLED"
      : telemetry.propulsionStatus || "NO DATA";

  const handleSetGateDriver = (on) => {
    if (on && gateBlocked) {
      log(
        "warning",
        "Inverter",
        "Gate driver ON refused: permission, brake state, emergency or link interlock"
      );
      return;
    }

    log("info", "Inverter", `Gate driver relay ${on ? "ON" : "OFF"} requested`);
    if (typeof sendGateCommand === "function") {
      if (sendGateCommand(on)) setGateRequested(on);
    } else {
      log(
        "error",
        "Inverter",
        "Gate command not sent: sendGateCommand missing in useBmsSocket.js"
      );
    }
  };

  if (page !== "main") {
    return (
      <DiagnosticsPage
        page={page}
        data={sideData}
        recorder={recorder}
        onNavigate={setPage}
        events={events}
        onClearLog={clearLog}
        onDownloadLog={downloadCsv}
        dataRate={dataRate}
        sensors={liveReadings}
        sensorExtrema={sensorExtrema}
        extremaSinceMs={extremaSinceMs}
        onResetExtrema={handleResetExtrema}
        commLost={isCommLost}
        measuredSpeed={measuredSpeed}
        telemetry={{
          ...telemetry,
          ebsPosition: unifiedEbsPosition,
          propulsionStatus: effectivePropulsionStatus,
        }}
      />
    );
  }

  return (
    <ControlCenter
      telemetryData={{
        ...telemetry,
        ebsPosition: unifiedEbsPosition,
        propulsionStatus: effectivePropulsionStatus,
        propulsionLocked: gateBlocked,
        commands,
        records,
        gateBlocked,
        connected,
        currentState: displayedState,
        communication,
        emergencyCondition: estopLatched
          ? 5
          : (bmsData?.emergencyCondition ?? 0),
      }}
      measuredSpeed={measuredSpeed}
      streamStats={streamStats}
      isCommLost={isCommLost}
      lastConfirmedState={lastConfirmedState}
      brakingInProcess={brakingInProcess}
      onEmergencyTrigger={handleEmergencyTrigger}
      onStateChange={handleStateChange}
      onSetChannel={sendChannelCommand}
      onSetGateDriver={handleSetGateDriver}
      gateRequested={gateRequested}
      sidebarData={sideData}
      sensors={sensors}
      sensorsSimulated={false}
      integrityVerdict={recorder.report?.verdict ?? "NO RUN"}
      onNavigate={setPage}
      events={events}
      onClearLog={clearLog}
      onDownloadLog={downloadCsv}
      dataRate={dataRate}
    />
  );
}

export default App;