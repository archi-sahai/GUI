import { useState, useEffect, useRef } from "react";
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

function App() {
  const [selectedState, setSelectedState] = useState(null);
  const [brakingInProcess, setBrakingInProcess] = useState(false);
  const [estopLatched, setEstopLatched] = useState(false);
  const [gateRequested, setGateRequested] = useState(null);
  const [clockNow, setClockNow] = useState(Date.now);

  // Observed min/max since run start (excluding invalid, stale, and simulated samples)
  const [extremaSinceMs, setExtremaSinceMs] = useState(Date.now);
  const [sensorExtrema, setSensorExtrema] = useState({});

  useEffect(() => {
    const id = setInterval(() => setClockNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  const { events, log, clear: clearLog, downloadCsv } = useEventLog();

  const {
    bmsData,
    liveReadings,
    heartbeats,
    communication,
    brakeApplied,
    lastPacketAt,
    streamStats,
    isCommLost,
    sendChannelCommand,
    sendEmergencyCommand,
    sendGateCommand,
  } = useBmsSocket();

  const dataRate = useDataRate(bmsData);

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

  const [rawTelemetry, setRawTelemetry] = useState({
    emergencyStop: false,
    hvEnabled: false,
    maintenanceMode: false,
    sdcClosed: true,
    ebsDeployed: false,

    // HV battery
    soc: 0,
    packVoltage: 0,
    packCurrent: 0,
    maxCellVoltage: 0,
    minCellVoltage: 0,
    maxCellTemp: 0,
    minCellTemp: 0,
    bmsStatus: "NO DATA",
    faultFlags: [],
    channelLiveOn: false,

    // LV battery
    lvsoc: 0,
    lvpackVoltage: 0,
    lvpackCurrent: 0,
    lvmaxCellVoltage: 0,
    lvminCellVoltage: 0,
    lvmaxCellTemp: 0,
    lvminCellTemp: 0,
    lvfaultFlags: [],
    lvBmsStatus: "NO DATA",

    propulsionStatus: "ENABLED",

    estopLatencyMs: 25,
    elecLatencyMs: 20,
    propulsionLatencyMs: 10,
    embeddedLatencyMs: 50,
    mechLatencyMs: 30,
  });

  // Hall 1 is reported in cm/s -> convert to m/s; mark stale on comm loss or age > 3 s.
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

  // Derive Diagnostics sidebar data from real liveReadings (no simulation).
  const rtdTemps = [1, 2, 3, 4, 5, 6].map((i) => {
    const r = liveReadings[`RTD Sensor ${i}`];
    return !isCommLost && r && Number.isFinite(r.v) && clockNow - r.t <= STALE_MS
      ? r.v
      : null;
  });
  const hasLiveTemps = rtdTemps.some((v) => v !== null);

  const imuX = liveReadings["IMU X"];
  const imuY = liveReadings["IMU Y"];
  const imuZ = liveReadings["IMU Z"];
  const hasLiveImu =
    !isCommLost &&
    [imuX, imuY, imuZ].some(
      (r) => r && Number.isFinite(r.v) && clockNow - r.t <= STALE_MS
    );

  const sideData = {
    temps: hasLiveTemps ? rtdTemps : null,
    imu:
      hasLiveImu || !hall1Stale
        ? {
            ax: imuX?.v ?? 0,
            ay: imuY?.v ?? 0,
            az: imuZ?.v ?? 0,
            roll: 0,
            pitch: 0,
            yaw: 0,
            velocity: measuredSpeed.mps ?? 0,
            position: 0,
          }
        : null,
    tempsSimulated: false,
    imuSimulated: false,
  };

  const [page, setPage] = useHashPage();
  const recorder = useSideRecorder(sideData, 1000);

  const telemetry = useSystemState({
    ...rawTelemetry,
    ...bmsData,
  });

  // Unified brake position label so SafetyStatusPanel and SystemStatus never conflict
  const unifiedEbsPosition =
    brakeApplied || bmsData?.ebsDeployed || rawTelemetry.ebsDeployed
      ? "Deployed"
      : brakingInProcess
        ? "Deploying..."
        : isCommLost || lastPacketAt === null
          ? "Unknown (Stale)"
          : "Retracted";

  const displayedState = telemetry.latencyFault
    ? "EMERGENCY"
    : selectedState !== null
      ? selectedState
      : telemetry.currentState;

  const lastConfirmedStateRef = useRef("NO DATA");
  if (!isCommLost && lastPacketAt !== null) {
    lastConfirmedStateRef.current = displayedState;
  }
  const lastConfirmedState = lastConfirmedStateRef.current;

  const telemEmergency = Number(bmsData?.emergencyCondition) || 0;

  // Per-sensor fault & recovery conditions (SR.8.1 / SR.8.5.2)
  const sensorFaultConditions = TRACKED_SIGNALS.map(({ name, slave }) => {
    const reading = liveReadings[name];
    const bounds = boundsFor(name);
    const isStale = Boolean(reading) && (isCommLost || clockNow - reading.t > STALE_MS);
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
      cause: "Brake command sent, waiting for master acknowledgement",
      clearedCause: "Brake applied (master acknowledged)",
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
      active: isCommLost && lastPacketAt !== null,
      severity: "error",
      source: "Telemetry",
      cause: `Telemetry stale (${streamStats.ageMs ?? "unknown"} ms) - readings marked stale; last confirmed state: ${lastConfirmedState}`,
      clearedCause: "Fresh telemetry resumed - live readings restored",
    },
    ...sensorFaultConditions,
  ]);

  const prevState = useRef(displayedState);

  useEffect(() => {
    if (prevState.current !== displayedState) {
      log("info", "State", `${prevState.current} -> ${displayedState}`);
      prevState.current = displayedState;
    }
  }, [displayedState, log]);

  const handleStateChange = (state) => {
    setRawTelemetry((prev) => {
      const next = { ...prev };

      LATENCY_KEYS.forEach((key) => {
        if (next[key] > LATENCY_LIMIT_MS) next[key] = 0;
      });

      return next;
    });

    setSelectedState(state);
  };

  const handleEmergencyTrigger = () => {
    setEstopLatched(true);
    setRawTelemetry((prev) => ({
      ...prev,
      emergencyStop: true,
    }));
    setSelectedState("EMERGENCY");
    setBrakingInProcess(true);
    sendEmergencyCommand();
  };

  useEffect(() => {
    if (brakeApplied) setBrakingInProcess(false);
  }, [brakeApplied]);

  const handleLatencyMeasured = (elapsedMs) => {
    log(
      elapsedMs > LATENCY_LIMIT_MS ? "critical" : "info",
      "Latency",
      `E-stop command latency ${elapsedMs} ms (limit ${LATENCY_LIMIT_MS} ms)`
    );

    setRawTelemetry((prev) => ({
      ...prev,
      estopLatencyMs: elapsedMs,
      emergencyStop: elapsedMs > LATENCY_LIMIT_MS ? true : prev.emergencyStop,
    }));

    if (elapsedMs > LATENCY_LIMIT_MS) {
      setSelectedState("EMERGENCY");
    }
  };

  const handleHeartbeatLoss = () => {
    log("critical", "Heartbeat", "Heartbeat lost: emergency triggered");
    setRawTelemetry((prev) => ({ ...prev, emergencyStop: true }));
    setSelectedState("EMERGENCY");
  };

  const handleSetGateDriver = (on) => {
    if (on && (estopLatched || telemEmergency > 0)) {
      log("warning", "Inverter", "Gate driver ON refused: emergency is latched");
      return;
    }

    setGateRequested(on);
    log("info", "Inverter", `Gate driver relay ${on ? "ON" : "OFF"} requested`);

    if (typeof sendGateCommand === "function") {
      sendGateCommand(on);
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
        telemetry={telemetry}
      />
    );
  }

  return (
    <ControlCenter
      telemetryData={{
        ...telemetry,
        ebsPosition: unifiedEbsPosition,
        links: heartbeats,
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
      onLatencyMeasured={handleLatencyMeasured}
      onHeartbeatLoss={handleHeartbeatLoss}
      onSetChannel={sendChannelCommand}
      onSetGateDriver={handleSetGateDriver}
      gateRequested={gateRequested}
      sidebarData={sideData}
      sensors={liveReadings}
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