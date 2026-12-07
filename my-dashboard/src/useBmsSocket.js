import { useState, useEffect, useRef, useCallback } from "react";

import { readSignals } from "./criticalSignalBounds";

const WS_URL = "ws://localhost:4000/";
const RECONNECT_MS = 1500;
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function useBmsSocket(onPacket, onSensorUpdate) {
  const [bmsData, setBmsData] = useState(null);
  const [liveReadings, setLiveReadings] = useState({});
  const [communication, setCommunication] = useState({
    telemetryToMaster: false,
    masterToPilot: false,
  });
  const [brakeApplied, setBrakeApplied] = useState(false);

  const wsRef = useRef(null);
  const onPacketRef = useRef(onPacket);
  onPacketRef.current = onPacket;

  const onSensorRef = useRef(onSensorUpdate);
  onSensorRef.current = onSensorUpdate;

  useEffect(() => {
    let closedByCleanup = false;
    let reconnectTimer = null;

    const connect = () => {
      if (closedByCleanup) return;

      const ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        setCommunication((prev) => ({ ...prev, telemetryToMaster: true }));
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
          // Raw messages have already been passed to the event logger.
          return;
        }

        if (!isRecord(parsed)) return;

        if (isRecord(parsed.communication)) {
          setCommunication((prev) => ({
            ...prev,
            ...parsed.communication,
          }));
        }

        if (typeof parsed.brakeApplied === "boolean") {
          setBrakeApplied(parsed.brakeApplied);
        }

        const nestedBmsData = isRecord(parsed.bmsData) ? parsed.bmsData : null;
        const t = Date.now();
        const update = {
          ...readSignals(parsed, t),
          ...(nestedBmsData ? readSignals(nestedBmsData, t) : {}),
        };
        if (Object.keys(update).length) {
          setLiveReadings((prev) => ({ ...prev, ...update }));
          onSensorRef.current?.(update);
        }
        // The bridge can interleave partial sensor, battery and status packets.
        const payload = nestedBmsData ?? parsed;
        setBmsData((prev) => ({ ...prev, ...payload }));
      };

      ws.onclose = () => {
        if (closedByCleanup) return;
        setCommunication((prev) => ({
          ...prev,
          telemetryToMaster: false,
          masterToPilot: false,
        }));
        if (!closedByCleanup) {
          reconnectTimer = setTimeout(connect, RECONNECT_MS);
        }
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
    (channel, enabled) => {
      sendRaw({ type: "channel", channel, enabled });
    },
    [sendRaw]
  );

  const sendEmergencyCommand = useCallback(() => sendRaw({ type: "emergency" }), [sendRaw]);

  return {
    bmsData,
    liveReadings,
    communication,
    brakeApplied,
    sendChannelCommand,
    sendEmergencyCommand,
  };
}
