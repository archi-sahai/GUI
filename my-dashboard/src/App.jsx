import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import ControlCenter from "./ControlCenter";
import { useSystemState } from "./useSystemState";
import { useBmsSocket } from "./useBmsSocket";
import DiagnosticsPage, { useHashPage, useSideRecorder } from "./SidePages";
import { checkCriticalSignals } from "./criticalSignalBounds";
import { useEventLog, useConditionLog, useDataRate } from "./useEventLog";
import "./theme.css";

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

const LATENCY_LIMIT_MS = 100;
const LATENCY_KEYS = [
  "estopLatencyMs",
  "elecLatencyMs",
  "propulsionLatencyMs",
  "embeddedLatencyMs",
  "mechLatencyMs",
];

function App() {
  const [selectedState, setSelectedState] = useState(null);

  // E-stop pressed = Emergency Condition 5 (latched).
  // Conditions 1-4 come from telemetry as bmsData.emergencyCondition.
  const [brakingInProcess, setBrakingInProcess] = useState(false);
  const [estopLatched, setEstopLatched] = useState(false);

  // Event log (SR.8.1 / SR.8.5.2)
  const { events, log, clear: clearLog, downloadCsv } = useEventLog();

  const handleSocketPacket = useCallback(
    (raw) => {
      const text = typeof raw === "string" ? raw : String(raw);
      log("info", "Bridge RX", text);
    },
    [log]
  );

  // -------------------------------------------------------------
  // LIVE BMS CONNECTION
  // -------------------------------------------------------------

  const activeSensorIssues = useRef(new Set());
  const handleSensorUpdate = useCallback((update) => {
    const { violations, warnings } = checkCriticalSignals({}, update);
    const active = activeSensorIssues.current;
    const issues = new Map();
    for (const issue of violations) issues.set(issue.signal, [issue, "critical"]);
    for (const issue of warnings) issues.set(issue.signal, [issue, "warning"]);

    for (const signal of Object.keys(update)) {
      if (issues.has(signal)) {
        if (active.has(signal)) continue;
        active.add(signal);
        const [issue, severity] = issues.get(signal);
        log(severity, signal, `${issue.value}: ${issue.reason}`);
      } else if (active.delete(signal)) {
        log("info", signal, "Reading returned within bounds");
      }
    }
  }, [log]);

  const {
    bmsData,
    communication,
    brakeApplied,
    sendEmergencyCommand,
    sendChannelCommand,
    liveReadings,
  } = useBmsSocket(handleSocketPacket, handleSensorUpdate);

  // Data refresh rate from the bridge (SR.8.5.4: 2 Hz or faster)
  const dataRate = useDataRate(bmsData);

  // -------------------------------------------------------------
  // INITIAL SYSTEM TELEMETRY
  // -------------------------------------------------------------

  const [rawTelemetry, setRawTelemetry] = useState({
    // SYSTEM STATE
    emergencyStop: false,
    hvEnabled: false,
    maintenanceMode: false,

    sdcClosed: true,
    ebsDeployed: false,

    hvalGreen: true,
    hvalRed: false,

    imdStatus: "OK",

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
    channelLiveOn: false,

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
    driveCurrent: 45.2,
    motorControllerStatus: "READY",
    converterStatus: "READY",
    propulsionStatus: "ENABLED",

    // LATENCIES
    estopLatencyMs: 25,
    elecLatencyMs: 20,
    propulsionLatencyMs: 10,
    embeddedLatencyMs: 50,
    mechLatencyMs: 30,

    // COMMUNICATION HEARTBEATS
    links: [
      { name: "Electrical SYS", lastHeartbeat: Date.now() },
      { name: "Propulsion System", lastHeartbeat: Date.now() },
      { name: "Embedded SYS", lastHeartbeat: Date.now() },
      { name: "Mech SYS", lastHeartbeat: Date.now() },
    ],
  });

  // -------------------------------------------------------------
  // HEARTBEAT UPDATE
  // -------------------------------------------------------------

  useEffect(() => {
    const id = setInterval(() => {
      setRawTelemetry((prev) => ({
        ...prev,
        links: prev.links.map((link) => ({
          ...link,
          lastHeartbeat: Date.now(),
        })),
      }));
    }, 60);

    return () => clearInterval(id);
  }, []);

  // -------------------------------------------------------------
  // Use live readings for the sensor panel and secondary views.
  const sideData = useMemo(() => {
    const imu = {};
    for (const [name, reading] of Object.entries(liveReadings)) {
      if (name.startsWith("IMU ")) imu[name.slice(4)] = reading.v;
    }
    return {
      temps: Array.from({ length: 6 }, (_, i) => liveReadings[`RTD Sensor ${i + 1}`]?.v),
      imu, tempsSimulated: false, imuSimulated: false,
    };
  }, [liveReadings]);

  const [page, setPage] = useHashPage();
  const recorder = useSideRecorder(sideData, 1000);

  // SIMULATION (non-BMS values only)
  // -------------------------------------------------------------

  useEffect(() => {
    const id = setInterval(() => {
      setRawTelemetry((prev) => ({
        ...prev,
        driveCurrent: +clamp(
          prev.driveCurrent + (Math.random() - 0.5) * 1.5,
          0,
          100
        ).toFixed(1),
      }));
    }, 500);

    return () => clearInterval(id);
  }, []);

  // -------------------------------------------------------------
  // MERGE BMS DATA
  // -------------------------------------------------------------

  const telemetry = useSystemState({
    ...rawTelemetry,
    ...bmsData,
    emergencyStop: rawTelemetry.emergencyStop || bmsData?.emergencyStop,
  }, liveReadings);

  // -------------------------------------------------------------
  // DISPLAYED SYSTEM STATE
  // -------------------------------------------------------------

  const displayedState = telemetry.currentState === "EMERGENCY"
    ? "EMERGENCY"
    : selectedState !== null
    ? selectedState
    : telemetry.currentState;

  // -------------------------------------------------------------
  // EVENT LOGGING
  // -------------------------------------------------------------

  const telemEmergency = Number(bmsData?.emergencyCondition) || 0;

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
      key: "hv-bms",
      active: telemetry.bmsStatus === "FAULT",
      severity: "error",
      source: "HV BMS",
      cause: `Fault: ${(telemetry.faultFlags || []).join(", ") || "unknown"}`,
    },
    {
      key: "lv-bms",
      active: telemetry.lvBmsStatus === "FAULT",
      severity: "error",
      source: "LV BMS",
      cause: `Fault: ${(telemetry.lvfaultFlags || []).join(", ") || "unknown"}`,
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
  ]);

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

  useEffect(() => {
    if (brakeApplied) setBrakingInProcess(false);
  }, [brakeApplied]);

  const handleEmergencyTrigger = () => {
    const sent = sendEmergencyCommand();
    if (sent) {
      setBrakingInProcess(!brakeApplied);
      log("critical", "E-stop", "Manual E-stop command sent to telemetry");
    } else {
      log("critical", "E-stop", "Manual E-stop command could not be sent to telemetry");
    }
    setEstopLatched(true);
    setRawTelemetry((prev) => ({
      ...prev,
      emergencyStop: true,
    }));
    setSelectedState("EMERGENCY");
  };

  // -------------------------------------------------------------
  // E-STOP LATENCY
  // -------------------------------------------------------------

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

  // -------------------------------------------------------------
  // HEARTBEAT LOSS
  // -------------------------------------------------------------

  const handleHeartbeatLoss = () => {
    log("critical", "Heartbeat", "Heartbeat lost: emergency triggered");
    setRawTelemetry((prev) => ({ ...prev, emergencyStop: true }));
    setSelectedState("EMERGENCY");
  };

  // -------------------------------------------------------------
  // RENDER
  // -------------------------------------------------------------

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
      />
    );
  }

  return (
    <ControlCenter
      telemetryData={{
        ...telemetry,
        currentState: displayedState,
        communication,
        emergencyCondition: estopLatched ? 5 : bmsData?.emergencyCondition ?? 0,
      }}
      brakingInProcess={brakingInProcess}
      onEmergencyTrigger={handleEmergencyTrigger}
      onStateChange={handleStateChange}
      onLatencyMeasured={handleLatencyMeasured}
      onHeartbeatLoss={handleHeartbeatLoss}
      onSetChannel={sendChannelCommand}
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