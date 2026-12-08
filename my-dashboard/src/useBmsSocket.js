import { useState, useEffect, useRef, useCallback } from "react";
import { readSignals } from "./criticalSignalBounds";

const WS_URL = "ws://localhost:4000/";
const RECONNECT_MS = 1500;
const STREAM_WINDOW_MS = 2000;
const COMM_TIMEOUT_MS = 3000;

const SUBSYSTEM_NAMES = [
  "Electrical SYS",
  "Propulsion System",
  "Embedded SYS",
  "Mech SYS",
];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function createInitialHeartbeats() {
  return SUBSYSTEM_NAMES.map((name) => ({
    name,
    lastHeartbeat: null, // null until an actual packet/heartbeat arrives
    pilotAgeMs: null,    // populated if Pilot explicitly reports age in ms
  }));
}

function pruneAndRate(timestamps, now) {
  const cutoff = now - STREAM_WINDOW_MS;
  while (timestamps.length && timestamps[0] < cutoff) {
    timestamps.shift();
  }
  return +(timestamps.length / (STREAM_WINDOW_MS / 1000)).toFixed(1);
}

function hasAnyKey(obj, keys) {
  return isRecord(obj) && keys.some((k) => obj[k] !== undefined);
}

function updateHeartbeatsFromPacket(prev, parsed, nestedBmsData, sensorUpdate, now) {
  // 1. If Pilot explicitly sends an array of links or a heartbeatAges map, use it directly.
  if (Array.isArray(parsed.links)) {
    return SUBSYSTEM_NAMES.map((name) => {
      const incoming = parsed.links.find((l) => l?.name === name);
      const existing = prev.find((l) => l.name === name);
      if (!incoming) return existing;
      return {
        name,
        lastHeartbeat: Number.isFinite(incoming.lastHeartbeat)
          ? incoming.lastHeartbeat
          : Number.isFinite(incoming.ageMs)
            ? now - incoming.ageMs
            : existing.lastHeartbeat,
        pilotAgeMs: Number.isFinite(incoming.ageMs) ? incoming.ageMs : null,
      };
    });
  }

  if (isRecord(parsed.heartbeatAges)) {
    return prev.map((link) => {
      const age = parsed.heartbeatAges[link.name];
      if (!Number.isFinite(age)) return link;
      return { ...link, lastHeartbeat: now - age, pilotAgeMs: age };
    });
  }

  // 2. Otherwise, advance each subsystem's heartbeat only when a real packet carries its data.
  const payload = nestedBmsData ?? parsed;
  const sensorKeys = Object.keys(sensorUpdate);

  const hitElectrical =
    Boolean(nestedBmsData) ||
    hasAnyKey(payload, [
      "soc", "packVoltage", "packCurrent", "bmsStatus",
      "lvsoc", "lvpackVoltage", "lvBmsStatus", "hvEnabled", "sdcClosed",
    ]);

  const hitPropulsion =
    hasAnyKey(payload, ["propulsionStatus", "gateDriverOn"]) ||
    sensorKeys.some((k) => k.startsWith("Hall Sensor"));

  const hitEmbedded =
    sensorKeys.length > 0 ||
    hasAnyKey(payload, ["emergencyCondition", "currentState", "communication"]);

  const hitMech =
    hasAnyKey(payload, ["ebsDeployed", "brakeApplied", "ebsPosition"]) ||
    sensorKeys.some(
      (k) =>
        k.startsWith("Pressure") ||
        k.startsWith("RTD Sensor") ||
        k.startsWith("LiDAR Sensor")
    );

  const hits = {
    "Electrical SYS": hitElectrical,
    "Propulsion System": hitPropulsion,
    "Embedded SYS": hitEmbedded,
    "Mech SYS": hitMech,
  };

  return prev.map((link) =>
    hits[link.name]
      ? { ...link, lastHeartbeat: now, pilotAgeMs: null }
      : link
  );
}

export function useBmsSocket(onPacket, onSensorUpdate) {
  const [bmsData, setBmsData] = useState(null);
  const [liveReadings, setLiveReadings] = useState({});
  const [heartbeats, setHeartbeats] = useState(createInitialHeartbeats);
  const [communication, setCommunication] = useState({
    telemetryToMaster: false,
    masterToPilot: false,
  });
  const [brakeApplied, setBrakeApplied] = useState(false);
  const [lastPacketAt, setLastPacketAt] = useState(null);
  const [streamStats, setStreamStats] = useState({
    overallHz: 0,
    sensorsHz: 0,
    bmsHz: 0,
    hall1Hz: 0,
    ageMs: null,
    wsOpen: false,
  });

  const wsRef = useRef(null);
  const wsOpenRef = useRef(false);
  const lastPacketRef = useRef(null);
  const streamBucketsRef = useRef({
    overall: [],
    sensors: [],
    bms: [],
    hall1: [],
  });

  const onPacketRef = useRef(onPacket);
  onPacketRef.current = onPacket;

  const onSensorRef = useRef(onSensorUpdate);
  onSensorRef.current = onSensorUpdate;

  // Periodic recomputation so rates decay to 0 Hz and staleness triggers even when packets stop.
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      const b = streamBucketsRef.current;
      const last = lastPacketRef.current;
      setStreamStats({
        overallHz: pruneAndRate(b.overall, now),
        sensorsHz: pruneAndRate(b.sensors, now),
        bmsHz: pruneAndRate(b.bms, now),
        hall1Hz: pruneAndRate(b.hall1, now),
        ageMs: last !== null ? now - last : null,
        wsOpen: wsOpenRef.current,
      });
    }, 500);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let closedByCleanup = false;
    let reconnectTimer = null;

    const connect = () => {
      if (closedByCleanup) return;

      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        wsOpenRef.current = true;
      };

      ws.onmessage = (event) => {
        if (closedByCleanup) return;
        const raw =
          typeof event.data === "string" ? event.data : String(event.data);

        if (typeof onPacketRef.current === "function") {
          onPacketRef.current(raw);
        }

        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }

        if (!isRecord(parsed)) return;

        const t = Date.now();
        lastPacketRef.current = t;
        setLastPacketAt(t);
        streamBucketsRef.current.overall.push(t);

        if (isRecord(parsed.communication)) {
          setCommunication((prev) => ({
            ...prev,
            ...parsed.communication,
          }));
        } else {
          // If the bridge didn't send explicit link booleans, a valid packet proves the link is alive.
          setCommunication({ telemetryToMaster: true, masterToPilot: true });
        }

        if (typeof parsed.brakeApplied === "boolean") {
          setBrakeApplied(parsed.brakeApplied);
        }

        const nestedBmsData = isRecord(parsed.bmsData) ? parsed.bmsData : null;
        const update = {
          ...readSignals(parsed, t),
          ...(nestedBmsData ? readSignals(nestedBmsData, t) : {}),
        };

        if (Object.keys(update).length) {
          streamBucketsRef.current.sensors.push(t);
          if (update["Hall Sensor 1"]) {
            streamBucketsRef.current.hall1.push(t);
          }
          setLiveReadings((prev) => ({ ...prev, ...update }));
          onSensorRef.current?.(update);
        }

        const payload = nestedBmsData ?? parsed;
        if (
          nestedBmsData ||
          hasAnyKey(payload, ["soc", "packVoltage", "lvsoc", "lvpackVoltage", "bmsStatus"])
        ) {
          streamBucketsRef.current.bms.push(t);
        }

        setHeartbeats((prev) =>
          updateHeartbeatsFromPacket(prev, parsed, nestedBmsData, update, t)
        );
        setBmsData((prev) => ({ ...prev, ...payload }));
      };

      ws.onclose = () => {
        if (closedByCleanup) return;
        wsOpenRef.current = false;
        setCommunication({
          telemetryToMaster: false,
          masterToPilot: false,
        });
        reconnectTimer = setTimeout(connect, RECONNECT_MS);
      };

      ws.onerror = () => {
        // onclose handles retry.
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) {
        wsRef.current.close();
      }
    };
  }, []);

  const sendRaw = useCallback((payload) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  const sendChannelCommand = useCallback(
    (channel, enabled) => sendRaw({ type: "channel", channel, enabled }),
    [sendRaw]
  );

  const sendEmergencyCommand = useCallback(
    () => sendRaw({ type: "emergency" }),
    [sendRaw]
  );

  const sendGateCommand = useCallback(
    (enabled) => sendRaw({ type: "gate", enabled }),
    [sendRaw]
  );

  const isCommLost =
    !streamStats.wsOpen ||
    communication.telemetryToMaster !== true ||
    communication.masterToPilot !== true ||
    streamStats.ageMs === null ||
    streamStats.ageMs > COMM_TIMEOUT_MS;

  return {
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
  };
}