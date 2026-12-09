import { WebSocketServer, WebSocket } from "ws";

const server = new WebSocketServer({host:"127.0.0.1",port:4001,
  verifyClient:({origin})=>["http://127.0.0.1:5173","http://localhost:5173"].includes(origin)});
let channel = false, gate = false, stopped = false;
const start = Date.now();
function send(client, packet) {
  if(client.readyState === WebSocket.OPEN) client.send(JSON.stringify({v:2,...packet}));
}
function telemetry(client,data) {
  send(client,{type:"telemetry",data:{simulated:true,...data}});
}
function snapshot() {
  const t=(Date.now()-start)/1000;
  const wave=(base,amplitude,phase=0)=>Number((base+amplitude*Math.sin(t+phase)).toFixed(2));
  return {
    packVoltage:wave(182,1),packCurrent:wave(1.4,.3),soc:78,maxCellVoltage:3.82,minCellVoltage:3.77,
    maxCellTemp:29,minCellTemp:26,bmsStatus:"OK",faultFlags:[],channelLiveOn:channel,
    lvpackVoltage:12.6,lvpackCurrent:.4,lvsoc:90,lvmaxCellVoltage:3.19,lvminCellVoltage:3.12,
    lvmaxCellTemp:27,lvminCellTemp:24,lvBmsStatus:"OK",lvfaultFlags:[],
    ...Object.fromEntries(Array.from({length:6},(_,i)=>["rtd"+(i+1),wave(24+i,1,i)])),
    lidar1:wave(2,.2),lidar2:wave(3,.2,1),hall1:stopped?0:wave(80,4),hall2:Math.floor(t*2),
    pressure1:wave(100,.4),imu:{ax:wave(0,.1),ay:wave(0,.1,1),az:9.81,gx:0,gy:0,gz:wave(0,.2),
      roll:wave(0,1),pitch:wave(0,1,1),yaw:0,velocity:stopped?0:.8,position:wave(5,1)},
    maintenanceMode:!stopped,sdcClosed:false,hvEnabled:false,emergencyCondition:stopped?5:0,
    emergencyStop:stopped,brakeApplied:stopped,brakeRequested:stopped,gateOnPermitted:!stopped,
    gateDriverOn:gate,propulsionStatus:gate?"ENABLED":"DISABLED",
    communication:{telemetryToMaster:true,masterToPilot:true}
  };
}
const heartbeats={"Electrical SYS":3,"Propulsion System":6,"Embedded SYS":2,"Mech SYS":4};
server.on("connection",client=>{
  telemetry(client,{...snapshot(),subsystemAgeMs:heartbeats});
  client.on("message",raw=>{
    let m;try {m=JSON.parse(raw)} catch{return}
    if(m.v!==2 || m.type!=="command" || typeof m.commandId!=="string")return;
    const ack=(status,reason)=>send(client,{type:"commandAck",source:"MASTER",command:m.command,commandId:m.commandId,status,reason});
    setTimeout(()=>{
      if(m.command==="ESTOP"){stopped=true;gate=false}
      else if(m.command==="HVBMS_CHANNEL" && typeof m.value==="boolean") channel=m.value;
      else if(m.command==="GATE_RELAY" && typeof m.value==="boolean" && !(stopped && m.value)) gate=m.value;
      else {ack("REJECTED","Unsupported command or gate inhibited");return}
      ack("RECEIVED");telemetry(client,snapshot());ack("EXECUTED");
    },40);
  });
});
setInterval(()=>{for(const c of server.clients)telemetry(c,snapshot())},200);
setInterval(()=>{for(const c of server.clients)telemetry(c,{subsystemAgeMs:heartbeats})},40);
server.on("listening",()=>console.log("Dashboard simulator ready. Open http://127.0.0.1:5173/pilot-demo.html"));
server.on("error",err=>{console.error(err.message);process.exit(1)});
