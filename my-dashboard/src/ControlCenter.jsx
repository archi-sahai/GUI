import { useState, useEffect } from "react";
import {
  Wifi,
  TrendingUp,
  Activity,
  Thermometer,
  ShieldCheck,
  Navigation,
  ClipboardList,
} from "lucide-react";
import SafetyStatusPanel from "./SafetyStatusPanel";
import { STATE_REQUIREMENTS } from "./stateRequirements";
import EStopButton from "./EStopButton";
import BatteryPanel from "./Batterypanel";
import LvBatteryPanel from "./LvBatterypanel";
import PropulsionPanel from "./Propulsionpanel";
import CommHeartbeatPanel from "./Commonheartbeatpanel";
import ThemeToggle from "./ThemeToggle";
import CommunicationStatus from "./CommunicationStatus";
import SensorPanel from "./Sensorpanel";
import InverterControl from "./InverterControl";

// ---------------------------------------------------------------
// TOP NAV BAR
// ---------------------------------------------------------------
function TopNav({ connected, isCommLost, streamStats }) {
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const timeString = now.toLocaleTimeString("en-US", { hour12: false });
  const dateString = now.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });

  const overallHz = streamStats?.overallHz ?? 0;

  return (
    <div className="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-xl px-5 py-3 mb-4">
      <div className="flex items-center gap-3">
        <span className="font-mono text-sm tracking-wider text-slate-300">
          LoopMIT
        </span>
      </div>

      <div className="flex flex-col items-center leading-none">
        <span className="font-mono text-lg tracking-widest text-slate-100">
          {timeString}
        </span>
        <span className="font-mono text-[11px] text-slate-500 mt-1">
          {dateString}
        </span>
      </div>

      <div className="flex items-center gap-4">
        <div
          className={`flex items-center gap-1.5 text-xs font-mono ${
            connected ? "text-emerald-400" : "text-slate-400"
          }`}
        >
          <Wifi className="w-3.5 h-3.5" />
          {connected ? "BRIDGE CONNECTED" : "BRIDGE OFFLINE"}
        </div>

        <div
          className={`text-xs font-mono ${
            isCommLost
              ? "text-red-400"
              : overallHz >= 2
                ? "text-emerald-400"
                : "text-amber-400"
          }`}
        >
          {isCommLost ? "LINK STALE" : `LIVE · ${overallHz.toFixed(1)} Hz`}
        </div>

        <ThemeToggle />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------
// SYSTEM STATUS WIDGET
// ---------------------------------------------------------------
function SystemStatus({
  currentState = "DEMO",
  sdcStatus = "Closed",
  ebsPosition = "Retracted",
  hvcContactors = "Closed",
  hvCurrentSafe = true,
  emergencyCondition = 0, // 0 = none, 1-4 = telemetry, 5 = E-stop
  onStateChange,
}) {
  const states = ["IDLE", "MAINTENANCE", "HV ACTIVE", "DEMO", "EMERGENCY"];

  const getStateStyle = (state, isActive) => {
    if (!isActive) {
      return "bg-slate-950/40 text-slate-600 border-slate-800/60 opacity-40";
    }

    switch (state) {
      case "EMERGENCY":
        return "bg-red-950/80 border-red-500 text-red-200 shadow-[0_0_12px_rgba(239,68,68,0.35)]";
      case "HV ACTIVE":
        return "bg-amber-950/80 border-amber-500 text-amber-200 shadow-[0_0_12px_rgba(245,158,11,0.35)]";
      case "DEMO":
        return "bg-cyan-950/80 border-cyan-400 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.35)]";
      case "MAINTENANCE":
        return "bg-purple-950/80 border-purple-500 text-purple-200 shadow-[0_0_12px_rgba(168,85,247,0.35)]";
      default:
        return "bg-emerald-950/80 border-emerald-500 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.35)]";
    }
  };

  const activeRequirements =
    STATE_REQUIREMENTS[currentState.toUpperCase()] || [];

  return (
    <div className="flex flex-col justify-between h-full pt-1">
      <div className="flex flex-wrap gap-1.5 justify-start">
        {states.map((state) => {
          const isActive = state === currentState.toUpperCase();
          const isEmergency = state === "EMERGENCY";

          return (
            <button
              key={state}
              disabled={isEmergency}
              onClick={() => {
                if (!isEmergency && onStateChange) {
                  onStateChange(state);
                }
              }}
              className={`px-2.5 py-1 rounded border text-[11px] font-mono font-bold tracking-wide transition-all duration-300 ${
                isEmergency ? "cursor-not-allowed" : "cursor-pointer"
              } ${getStateStyle(state, isActive)}`}
            >
              {state}
            </button>
          );
        })}
      </div>

      <div
        className={`mt-3 font-mono text-xs font-bold tracking-wide ${
          emergencyCondition ? "text-red-400" : "text-slate-500"
        }`}
      >
        {emergencyCondition
          ? `Emergency Condition ${emergencyCondition}`
          : "Emergency Condition: none"}
      </div>

      <div className="mt-4 pt-2.5 border-t border-slate-800/80 flex flex-col gap-1.5">
        {activeRequirements.map((req) => {
          const isMet = req.check({
            sdcStatus,
            ebsPosition,
            hvcContactors,
            hvCurrentSafe,
          });
          return (
            <div
              key={req.text}
              className="flex items-center gap-2 text-xs font-mono"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                  isMet ? "bg-emerald-400" : "bg-red-500"
                }`}
              />
              <span className={isMet ? "text-slate-400" : "text-red-400"}>
                {req.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------
// MASTER GRID SHELL
// ---------------------------------------------------------------
const SPAN_CLASSES = {
  4: "md:col-span-4",
  6: "md:col-span-6",
  8: "md:col-span-8",
  12: "md:col-span-12",
};

function Panel({ title, span = 4, height = "h-auto", children }) {
  return (
    <div
      className={`col-span-12 ${SPAN_CLASSES[span]} bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col ${height}`}
    >
      <h3 className="font-mono text-xs tracking-wider text-slate-400 uppercase mb-3 flex-shrink-0">
        {title}
      </h3>

      <div className="flex-1 min-h-0">
        {children ? (
          children
        ) : (
          <div className="text-slate-600 text-xs font-mono">
            // widget goes here
          </div>
        )}
      </div>
    </div>
  );
}

export default function ControlCenter({
  telemetryData,
  measuredSpeed,
  streamStats,
  isCommLost,
  lastConfirmedState,
  onEmergencyTrigger,
  onStateChange,
  onLatencyMeasured,
  onHeartbeatLoss,
  onSetChannel,
  sidebarData,
  integrityVerdict,
  onNavigate,
  sensors,
  sensorsSimulated,
  onToggleSensor,
  brakingInProcess,
  events,
  onClearLog,
  onDownloadLog,
  dataRate,
  onSetGateDriver,
  gateRequested,
}) {
  const validTemps = Array.isArray(sidebarData?.temps)
    ? sidebarData.temps.filter((v) => typeof v === "number" && Number.isFinite(v))
    : [];
  const maxTemp = validTemps.length ? Math.max(...validTemps) : null;
  const velocity = measuredSpeed?.mps ?? sidebarData?.imu?.velocity;

  const eventList = Array.isArray(events) ? events : [];
  const recentCritical = eventList.some(
    (e) => e.severity === "critical" && Date.now() - e.t < 5 * 60 * 1000,
  );
  const verdictColor = {
    PASS: "text-emerald-400",
    WARN: "text-amber-400",
    FAIL: "text-red-400",
  };

  const telemetry = telemetryData || {};
  const gateLocked = Boolean(
    telemetry.gateBlocked || telemetry.propulsionLocked,
  );

  return (
    <div className="min-h-screen w-full bg-slate-950 text-slate-100 p-4">
      <TopNav
        connected={telemetry.connected}
        isCommLost={isCommLost}
        streamStats={streamStats}
      />

      <div className="grid grid-cols-12 gap-4">
        {/* System status panel */}
        <Panel title="System status" span={4}>
          <SystemStatus
            currentState={telemetry?.currentState}
            sdcStatus={telemetry?.sdcStatus}
            ebsPosition={telemetry?.ebsPosition}
            hvcContactors={telemetry?.hvcContactors}
            hvCurrentSafe={telemetry?.hvCurrentSafe}
            emergencyCondition={telemetry?.emergencyCondition}
            onStateChange={onStateChange}
          />
        </Panel>

        {/* Emergency control + Measured Speed panel */}
        <Panel title="Emergency control & Speed" span={4}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 h-full items-center">
            <EStopButton
              result={telemetry.commands?.ESTOP}
              onTrigger={onEmergencyTrigger}
              currentState={telemetry?.currentState}
              onLatencyMeasured={onLatencyMeasured}
              displayLatencyMs={telemetry?.estopLatencyMs}
            />

            <div
              className={`rounded-xl border p-3 flex flex-col justify-between h-full ${
                measuredSpeed?.stale
                  ? "border-amber-500/40 bg-amber-950/15"
                  : "border-slate-800 bg-slate-950/60"
              }`}
            >
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider text-slate-400">
                <span>Measured Speed</span>
                <span
                  className={
                    measuredSpeed?.stale
                      ? "text-amber-400 font-bold"
                      : "text-emerald-400 font-bold"
                  }
                >
                  {measuredSpeed?.stale
                    ? measuredSpeed?.hasEverReceived
                      ? "STALE"
                      : "NO DATA"
                    : "LIVE"}
                </span>
              </div>

              <div className="my-2">
                <div className="font-mono text-3xl font-bold tracking-tight text-slate-100">
                  {measuredSpeed?.mps !== null &&
                  measuredSpeed?.mps !== undefined
                    ? measuredSpeed.mps.toFixed(2)
                    : "--"}
                  <span className="text-sm font-normal text-slate-400 ml-1">
                    m/s
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                  Hall 1:{" "}
                  {measuredSpeed?.rawCmps !== null &&
                  measuredSpeed?.rawCmps !== undefined
                    ? `${measuredSpeed.rawCmps.toFixed(0)} cm/s`
                    : "--"}
                </div>
              </div>

              <div className="font-mono text-[10px] text-slate-500 border-t border-slate-800/80 pt-1.5">
                Hall 1 rate: {(streamStats?.hall1Hz ?? 0).toFixed(1)} Hz
              </div>
            </div>
          </div>
        </Panel>

        {/* Safety status panel */}
        <Panel title="Safety status" span={4}>
          <SafetyStatusPanel telemetryData={telemetry} />
        </Panel>

        {/* COMMUNICATION STATUS */}
        <CommunicationStatus
          communication={telemetry?.communication}
          braking={brakingInProcess}
          commLost={isCommLost}
          lastConfirmedState={lastConfirmedState}
        />

        {/* HV Battery panel */}
        <Panel title="HV Battery" span={4}>
          <BatteryPanel telemetryData={telemetry} onSetChannel={onSetChannel} />
        </Panel>

        {/* LV Battery panel */}
        <Panel title="LV Battery" span={4}>
          <LvBatteryPanel telemetryData={telemetry} />
        </Panel>

        {/* Propulsion panel */}
        <div className="col-span-12 md:col-span-4 flex flex-col gap-4">
          <Panel title="Propulsion">
            <PropulsionPanel telemetryData={telemetry} />
            <InverterControl
              confirmedOn={telemetry?.gateDriverOn}
              requestedOn={gateRequested}
              onSet={onSetGateDriver}
              locked={gateLocked}
            />
            {gateLocked && (
              <div className="mt-2 font-mono text-[11px] text-amber-300">
                Propulsion disabled — EBS:{" "}
                <strong>{telemetry?.ebsPosition || "Locked"}</strong>
              </div>
            )}
          </Panel>

          {/* Communication panel */}
          <Panel title="Communication & Heartbeat" span={4}>
            <CommHeartbeatPanel
              links={telemetry?.links}
              systemFaults={telemetry?.systemFaults}
              onHeartbeatLoss={onHeartbeatLoss}
            />
          </Panel>
        </div>

        {/* Sensor panel */}
        <Panel title="Sensors" span={12}>
          <SensorPanel
            sensors={sensors}
            simulated={sensorsSimulated}
            onToggleSim={onToggleSensor}
            commLost={isCommLost}
            streamStats={streamStats}
          />
        </Panel>

        {/* Command feedback panel */}
        <Panel title="Command feedback" span={12}>
          <div className="grid gap-3 md:grid-cols-3">
            {["ESTOP", "GATE_RELAY", "HVBMS_CHANNEL"].map((name) => {
              const r = telemetry.commands?.[name];
              return (
                <div key={name} className="font-mono text-sm">
                  <strong>{name}</strong>
                  <p>
                    {typeof r?.value === "boolean"
                      ? r.value
                        ? "ON · "
                        : "OFF · "
                      : ""}
                    {r?.status ?? "No request"} {r?.reason}
                  </p>
                  {Number.isFinite(r?.latencyMs) && (
                    <p
                      className={
                        r.latencyMs < 100 ? "text-emerald-400" : "text-red-400"
                      }
                    >
                      Master receipt RTT: {r.latencyMs.toFixed(1)} ms
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <details className="mt-3">
            <summary>Incoming Pilot and command records (latest 100)</summary>
            <pre className="max-h-64 overflow-auto text-xs">
              {telemetry.records?.map((x) => JSON.stringify(x)).join("\n")}
            </pre>
          </details>
        </Panel>

        {/* Diagnostics: each button opens a full page with a way back */}
        <Panel title="Diagnostics" span={12}>
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              {
                id: "motion",
                label: "Motion Profile",
                Icon: TrendingUp,
                summary:
                  typeof velocity === "number"
                    ? `${velocity.toFixed(2)} m/s · 10 m/s target`
                    : "10 m/s target · Run CSV",
                color: "text-amber-300",
              },
              {
                id: "health",
                label: "Sensor Health",
                Icon: Activity,
                summary: "Min / Max · Since run start",
                color: "text-cyan-300",
              },
              {
                id: "temps",
                label: "Temperatures",
                Icon: Thermometer,
                summary:
                  typeof maxTemp === "number" && Number.isFinite(maxTemp)
                    ? `max ${maxTemp.toFixed(1)} °C`
                    : "NO DATA",
                color: "text-slate-300",
              },
              {
                id: "integrity",
                label: "Integrity",
                Icon: ShieldCheck,
                summary: integrityVerdict || "NO RUN",
                color: verdictColor[integrityVerdict] || "text-slate-500",
              },
              {
                id: "imu",
                label: "IMU",
                Icon: Navigation,
                summary:
                  typeof velocity === "number"
                    ? `${velocity.toFixed(2)} m/s`
                    : "NO DATA",
                color: "text-slate-300",
              },
              {
                id: "events",
                label: "Event Log",
                Icon: ClipboardList,
                summary: recentCritical
                  ? `${eventList.length} events · CRITICAL`
                  : `${eventList.length} events`,
                color: recentCritical ? "text-red-400" : "text-slate-300",
              },
            ].map(({ id, label, Icon, summary, color }) => (
              <button
                key={id}
                onClick={() => onNavigate && onNavigate(id)}
                className="flex items-center gap-4 text-left px-5 py-6 rounded-xl border-2 border-slate-700 bg-slate-950/50 hover:border-cyan-500 hover:bg-slate-900 active:scale-[0.98] transition-all cursor-pointer"
              >
                <Icon className="w-8 h-8 text-cyan-400 flex-shrink-0" />
                <span className="flex flex-col gap-1">
                  <span className="font-mono text-base text-slate-100">
                    {label}
                  </span>
                  <span className={`font-mono text-xs ${color}`}>
                    {summary}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}