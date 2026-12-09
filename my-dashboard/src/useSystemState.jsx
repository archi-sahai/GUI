import { checkCriticalSignals } from "./criticalSignalBounds";

export function useSystemState(raw, liveReadings = {}) {
  const criticalSignalResult = checkCriticalSignals({}, liveReadings);
  const latencyFault = [
    "estopLatencyMs",
    "elecLatencyMs",
    "propulsionLatencyMs",
    "embeddedLatencyMs",
    "mechLatencyMs",
  ].some((key) => Number.isFinite(raw[key]) && raw[key] >= 100);
  const condition = Number(raw.emergencyCondition);
  const masterEmergency =
    Number.isInteger(condition) && condition >= 1 && condition <= 4;
  let currentState = "IDLE";
  if (
    !criticalSignalResult.ok ||
    masterEmergency ||
    raw.emergencyStop ||
    latencyFault
  )
    currentState = "EMERGENCY";
  else if (raw.maintenanceMode) currentState = "MAINTENANCE";
  else if (raw.hvEnabled) currentState = "HV ACTIVE";

  return {
    ...raw,
    currentState,
    criticalSignalResult,
    latencyFault,
    sdcStatus:
      typeof raw.sdcClosed !== "boolean"
        ? "UNKNOWN"
        : raw.sdcClosed
          ? "Closed"
          : "Open",
    ebsPosition:
      typeof raw.ebsDeployed !== "boolean"
        ? "UNKNOWN"
        : raw.ebsDeployed
          ? "Deployed"
          : "Retracted",
    hvcContactors:
      typeof raw.hvEnabled !== "boolean"
        ? "UNKNOWN"
        : raw.hvEnabled
          ? "Closed"
          : "Open",
    hvCurrentSafe: raw.hvCurrentSafe,
    systemFaults: raw.systemFaults ?? [],
  };
}
