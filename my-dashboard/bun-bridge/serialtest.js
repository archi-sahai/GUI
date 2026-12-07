import { SerialPort } from "serialport";
const port = new SerialPort({ path: "COM5", baudRate: 115200 });
port.on("open", () => {
  console.log("PORT OPEN, resetting ESP32...");
  setTimeout(() => {
    port.set({ dtr: false, rts: true }, () =>
      setTimeout(() => port.set({ dtr: false, rts: false }), 250)
    );
  }, 300);
});
port.on("data", (d) => process.stdout.write(d.toString()));
port.on("error", (e) => console.log("ERROR:", e.message));
setInterval(() => console.log("...still waiting"), 3000);