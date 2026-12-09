import { useCallback, useEffect, useRef, useState } from "react";
import { readSignals } from "./criticalSignalBounds";

const isObject = (data) =>
  data !== null && typeof data === "object" && !Array.isArray(data);
const demo = window.location.pathname === "/pilot-demo.html";
const offline = { telemetryToMaster: false, masterToPilot: false };

export function useBmsSocket(onCommand, onSensorUpdate) {
  const wsRef = useRef(null),
    outstanding = useRef(new Map());
  const handlers = useRef({});
  handlers.current = { onCommand, onSensorUpdate };
  const [bmsData, setBmsData] = useState({});
  const [liveReadings, setLiveReadings] = useState({});
  const [communication, setCommunication] = useState(offline);
  const [brakeApplied, setBrakeApplied] = useState(null);
  const [commands, setCommands] = useState({});
  const [records, setRecords] = useState([]);
  const [connected, setConnected] = useState(false);

  const publish = useCallback((item, status, reason) => {
    const result = {
      commandId: item.commandId,
      command: item.command,
      value: item.value,
      status,
      latencyMs: item.latencyMs,
      reason,
    };
    handlers.current.onCommand?.(result);
    setCommands((prev) => {
      if (
        status !== "SENT" &&
        status !== "NOT SENT" &&
        prev[item.command]?.commandId !== item.commandId
      )
        return prev;
      return { ...prev, [item.command]: result };
    });
  }, []);

  useEffect(() => {
    let done = false,
      timer;
    function connect() {
      const ws = new WebSocket(demo ? "ws://127.0.0.1:4001/" : "ws://localhost:4000/");
      wsRef.current = ws;
      ws.onopen = () => {
        if (!done) setConnected(true);
      };
      ws.onmessage = (e) => {
        if (done) return;
        const arrived = performance.now();
        let p;
        try {
          p = JSON.parse(e.data);
        } catch {
          return;
        }
        if (p?.v !== 2) return;
        // Store actual envelopes including fields without a dashboard widget.
        setRecords((prev) => [p, ...prev.slice(0, 99)]);
        if (p.type === "telemetry" && isObject(p.data)) {
          const d = p.guiData ?? p.data,
            t = Date.now();
          if (isObject(d.communication))
            setCommunication({
              telemetryToMaster: d.communication.telemetryToMaster === true,
              masterToPilot: d.communication.masterToPilot === true,
            });
          if ("brakeApplied" in d)
            setBrakeApplied(
              typeof d.brakeApplied === "boolean" ? d.brakeApplied : null,
            );
          const mapped = { ...d };
          if ("brakeApplied" in d) mapped.ebsDeployed = d.brakeApplied;
          if (isObject(d.subsystemAgeMs))
            mapped.links = Object.entries(d.subsystemAgeMs).map(
              ([name, age]) => ({
                name,
                lastHeartbeat: Number.isFinite(age) && age >= 0 ? t - age : 0,
              }),
            );
          const updates = readSignals(d, t);
          for (const [name, r] of Object.entries(updates)) {
            if (
              !Number.isFinite(r.v) ||
              (!demo && p.data.simulated === true) ||
              ["INVALID", "STALE", "DISABLED_OR_SIMULATED"].includes(
                p.data.signalHealth?.[name],
              )
            )
              r.v = null;
          }
          if (Object.keys(updates).length) {
            setLiveReadings((prev) => ({ ...prev, ...updates }));
            handlers.current.onSensorUpdate?.(updates);
          }
          setBmsData((prev) => ({
            ...prev,
            ...mapped,
            ...(d.imu ? { imu: { ...prev.imu, ...d.imu } } : {}),
          }));
          return;
        }
        const item = outstanding.current.get(p.commandId);
        if (!item || item.command !== p.command) return;
        if (p.type === "commandAck" && p.source === "MASTER") {
          if (p.status === "RECEIVED") {
            if (item.latencyMs != null) return;
            item.latencyMs = arrived - item.start;
          } else if (["REJECTED", "EXECUTED"].includes(p.status)) {
            outstanding.current.delete(p.commandId);
          } else return;
          publish(item, p.status, p.reason);
        } else if (p.type === "commandError" || p.type === "commandTimeout") {
          outstanding.current.delete(p.commandId);
          publish(
            item,
            p.type === "commandTimeout" ? "TIMEOUT" : "NOT SENT",
            p.reason ?? p.stage,
          );
        }
      };
      ws.onclose = () => {
        if (done) return;
        setConnected(false);
        setCommunication(offline);
        setBrakeApplied(null);
        setBmsData({});
        setLiveReadings({});
        for (const item of outstanding.current.values())
          publish(item, "UNCONFIRMED", "connection lost");
        outstanding.current.clear();
        timer = setTimeout(connect, 1500);
      };
    }
    connect();
    return () => {
      done = true;
      clearTimeout(timer);
      outstanding.current.clear();
      wsRef.current?.close();
    };
  }, [publish]);

  const send = useCallback(
    (command, value) => {
      const commandId = crypto.randomUUID();
      const json = JSON.stringify({
        v: 2,
        type: "command",
        commandId,
        command,
        value,
      });
      const item = { commandId, command, value };
      const ws = wsRef.current;
      if (ws?.readyState !== WebSocket.OPEN) {
        publish(item, "NOT SENT", "bridge disconnected");
        return false;
      }
      try {
        item.start = performance.now();
        ws.send(json);
      } catch {
        publish(item, "NOT SENT", "WebSocket write failed");
        return false;
      }
      outstanding.current.set(commandId, item);
      publish(item, "SENT");
      return true;
    },
    [publish],
  );
  return {
    bmsData,
    liveReadings,
    communication,
    brakeApplied,
    commands,
    records,
    connected,
    sendEmergencyCommand: () => send("ESTOP"),
    sendChannelCommand: (channel, enabled) =>
      typeof (enabled ?? channel) === "boolean" &&
      send("HVBMS_CHANNEL", enabled ?? channel),
    sendGateCommand: (on) => typeof on === "boolean" && send("GATE_RELAY", on),
  };
}
