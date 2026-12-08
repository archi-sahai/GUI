import { useState, useEffect, useRef } from "react";
import ControlCenter from "./ControlCenter";
import { useSystemState } from "./useSystemState";
import { useBmsSocket } from "./useBmsSocket";
import DiagnosticsPage, { useHashPage, useSideRecorder } from "./Sidepages";
import { SENSOR_GROUPS } from "./Sensorpanel";
import { useEventLog, useConditionLog, useDataRate } from "./useEventLog";
import "./theme.css";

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
  const [brakingInProcess, setBrakingInProcess] = useState(false);
  const [estopLatched, setEstopLatched] = useState(false);
  const [gateRequested, setGateRequested] = useState(null);

  const { events, log, clear: clearLog, downloadCsv } = useEventLog();

  const {
    bmsData,
    communication,
    brakeApplied,
    sendChannelCommand,
    sendEmergencyCommand,
    sendGateCommand,
  } = useBmsSocket();

  const dataRate = useDataRate(bmsData);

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

    links: [
      { name: "Electrical SYS", lastHeartbeat: Date.now() },
      { name: "Propulsion System", lastHeartbeat: Date.now() },
      { name: "Embedded SYS", lastHeartbeat: Date.now() },
      { name: "Mech SYS", lastHeartbeat: Date.now() },
    ],
  });

  // Existing dashboard heartbeat update.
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

  // Existing sidebar simulation used by the diagnostics recorder.
  const [sideData, setSideData] = useState({
    temps: null,
    imu: null,
    tempsSimulated: true,
    imuSimulated: true,
  });

  useEffect(() => {
    let tick = 0;
    let pos = 0;
    let vel = 0;

    const id = setInterval(() => {
      const phase = tick % 40;

      if (phase === 0) {
        pos = 0;
        vel = 0;
      }

      let a = 0;
      if (phase < 10) a = 2;
      else if (phase < 20) a = 0;
      else if (phase < 30) a = vel > 0 ? -2 : 0;

      vel = Math.max(0, vel + a);
      pos += vel;
      tick += 1;

      setSideData((prev) => ({
        ...prev,
        temps: [0, 1, 2, 3, 4, 5].map((i) =>
          +(30 + i * 1.5 + Math.random() * 2).toFixed(1)
        ),
        imu: {
          ax: a,
          ay: 0,
          az: 9.81,
          roll: 0,
          pitch: 0,
          yaw: 0,
          velocity: vel,
          position: pos,
        },
      }));
    }, 1000);

    return () => clearInterval(id);
  }, []);

  const [page, setPage] = useHashPage();
  const recorder = useSideRecorder(sideData, 1000);

  // Existing sensor-panel simulation.
  const [sensors, setSensors] = useState({});
  const sensorsSimulated = true;
  const killedSensors = useRef(new Set());

  useEffect(() => {
    const defs = SENSOR_GROUPS.flatMap((group) => group.sensors);

    const tick = () => {
      const now = Date.now();

      setSensors((prev) => {
        const next = { ...prev };

        defs.forEach((def) => {
          if (killedSensors.current.has(def.name)) return;

          next[def.name] = {
            v: +(def.sim + (Math.random() - 0.5) * 0.6).toFixed(2),
            t: now,
          };
        });

        return next;
      });
    };

    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, []);

  const handleToggleSensor = (name) => {
    const killed = killedSensors.current;
    if (killed.has(name)) killed.delete(name);
    else killed.add(name);
  };

  const telemetry = useSystemState({
    ...rawTelemetry,
    ...bmsData,
  });

  const displayedState = telemetry.latencyFault
    ? "EMERGENCY"
    : selectedState !== null
      ? selectedState
      : telemetry.currentState;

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
      />
    );
  }

  return (
    <ControlCenter
      telemetryData={{
        ...telemetry,
        currentState: displayedState,
        communication,
        emergencyCondition: estopLatched
          ? 5
          : (bmsData?.emergencyCondition ?? 0),
      }}
      brakingInProcess={brakingInProcess}
      onEmergencyTrigger={handleEmergencyTrigger}
      onStateChange={handleStateChange}
      onLatencyMeasured={handleLatencyMeasured}
      onHeartbeatLoss={handleHeartbeatLoss}
      onSetChannel={sendChannelCommand}
      onSetGateDriver={handleSetGateDriver}
      gateRequested={gateRequested}
      sidebarData={sideData}
      sensors={sensors}
      sensorsSimulated={sensorsSimulated}
      onToggleSensor={handleToggleSensor}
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