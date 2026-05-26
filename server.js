const express = require("express");
const http = require("http");
const WebSocket = require("ws");

const app = express();
app.use(express.static("public"));
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });
const PORT = process.env.PORT || 3000;
const rooms = new Map();
const sockets = new Map();
const WORLD = { w: 2400, h: 1800 };

function rand(min, max) { return Math.random() * (max - min) + min; }
function makeId() { return Math.random().toString(36).slice(2, 10); }
function makeCode() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  let a = "";
  for (let i = 0; i < 4; i++) a += letters[Math.floor(Math.random() * letters.length)];
  return `${a}-${Math.floor(100 + Math.random() * 900)}`;
}
function makeWorld() {
  const buildings = [
    {id:"house1",x:280,y:240,w:330,h:250,door:{x:430,y:240,w:58,h:18},name:"Blue House",furniture:[{type:"fridge",x:330,y:295,w:35,h:50},{type:"stove",x:380,y:295,w:42,h:42},{type:"bed",x:500,y:390,w:70,h:45},{type:"shelf",x:318,y:438,w:82,h:28}]},
    {id:"store",x:880,y:260,w:420,h:300,door:{x:1050,y:260,w:70,h:18},name:"Corner Store",furniture:[{type:"shelf",x:930,y:335,w:115,h:28},{type:"shelf",x:930,y:405,w:115,h:28},{type:"counter",x:1140,y:310,w:90,h:35},{type:"fridge",x:1200,y:415,w:35,h:70}]},
    {id:"clinic",x:1480,y:620,w:360,h:250,door:{x:1615,y:620,w:72,h:18},name:"Clinic",furniture:[{type:"medcab",x:1525,y:685,w:45,h:65},{type:"bed",x:1645,y:730,w:80,h:45},{type:"desk",x:1740,y:680,w:60,h:45}]},
    {id:"garage",x:420,y:1040,w:320,h:260,door:{x:540,y:1040,w:78,h:18},name:"Garage",furniture:[{type:"toolbox",x:470,y:1105,w:60,h:38},{type:"shelf",x:585,y:1100,w:95,h:28},{type:"crate",x:635,y:1210,w:55,h:45}]},
    {id:"twoStory",x:1170,y:1070,w:390,h:320,door:{x:1325,y:1070,w:70,h:18},name:"Two-Story House",furniture:[{type:"stairs",x:1215,y:1120,w:70,h:55},{type:"bed",x:1440,y:1230,w:75,h:45},{type:"fridge",x:1230,y:1300,w:35,h:50},{type:"table",x:1330,y:1195,w:70,h:45}]}
  ];
  const trees = [];
  for (let i = 0; i < 55; i++) trees.push({x:rand(80,WORLD.w-80),y:rand(80,WORLD.h-80),r:rand(15,28)});
  return { buildings, trees, walls: [] };
}
function isInRect(x, y, r) { return x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h; }
function isDoor(b, x, y) { return isInRect(x, y, b.door); }
function wallCollision(room, x, y, radius) {
  if (x < radius || y < radius || x > WORLD.w - radius || y > WORLD.h - radius) return true;
  for (const w of room.world.walls) {
    if (x+radius>w.x && x-radius<w.x+w.w && y+radius>w.y && y-radius<w.y+w.h) return true;
  }
  for (const b of room.world.buildings) {
    const near = x > b.x-radius && x < b.x+b.w+radius && y > b.y-radius && y < b.y+b.h+radius;
    if (!near || isDoor(b,x,y)) continue;
    const touchingLeft = Math.abs(x-b.x)<radius && y>b.y && y<b.y+b.h;
    const touchingRight = Math.abs(x-(b.x+b.w))<radius && y>b.y && y<b.y+b.h;
    const touchingTop = Math.abs(y-b.y)<radius && x>b.x && x<b.x+b.w;
    const touchingBottom = Math.abs(y-(b.y+b.h))<radius && x>b.x && x<b.x+b.w;
    if (touchingLeft || touchingRight || touchingTop || touchingBottom) return true;
  }
  return false;
}
function findSpawn(room) {
  return {x:rand(160,WORLD.w-160), y:rand(160,WORLD.h-160)};
}
function publicState(room) {
  return {
    code: room.code, world: room.world,
    players: Array.from(room.players.values()).map(p => ({id:p.id,name:p.name,x:p.x,y:p.y,angle:p.angle,hp:p.hp,ammo:p.ammo,reserve:p.reserve,score:p.score})),
    zombies: room.zombies,
    bullets: room.bullets.map(b => ({x:b.x,y:b.y})),
    serverTime: Date.now()
  };
}
function send(ws,obj){ if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function broadcast(room,obj){ const msg=JSON.stringify(obj); for(const p of room.players.values()){ const ws=sockets.get(p.socketId); if(ws&&ws.readyState===WebSocket.OPEN) ws.send(msg); } }
function addPlayer(room, ws, name) {
  const s = findSpawn(room);
  room.players.set(ws._id,{id:ws._id,socketId:ws._id,name:String(name||"Player").slice(0,16),x:s.x,y:s.y,angle:0,hp:100,ammo:12,reserve:0,score:0,input:{},lastShot:0});
  ws._roomCode = room.code;
  send(ws,{type:"joined",id:ws._id,code:room.code,state:publicState(room)});
  broadcast(room,{type:"chat",text:`${name||"Player"} joined ${room.code}.`});
}
function createRoom(ws,name){ let code=makeCode(); while(rooms.has(code)) code=makeCode(); const room={code,world:makeWorld(),players:new Map(),zombies:[],bullets:[],lastZombieSpawn:Date.now(),createdAt:Date.now()}; rooms.set(code,room); addPlayer(room,ws,name); }
function spawnZombie(room) {
  const side = Math.floor(Math.random()*4); let x,y;
  if(side===0){x=rand(20,WORLD.w-20);y=20} if(side===1){x=WORLD.w-20;y=rand(20,WORLD.h-20)} if(side===2){x=rand(20,WORLD.w-20);y=WORLD.h-20} if(side===3){x=20;y=rand(20,WORLD.h-20)}
  room.zombies.push({id:makeId(),x,y,hp:45,speed:rand(40,68),biteCooldown:0});
}
function nearestPlayer(room,x,y){ let best=null,d2=Infinity; for(const p of room.players.values()){ if(p.hp<=0) continue; const dx=p.x-x,dy=p.y-y,d=dx*dx+dy*dy; if(d<d2){best=p;d2=d;} } return best; }
function updateRoom(room,dt) {
  const now = Date.now();
  const target = Math.min(8 + Math.floor((now-room.createdAt)/25000), 35);
  if(room.zombies.length<target && now-room.lastZombieSpawn>1400){ spawnZombie(room); room.lastZombieSpawn=now; }
  for(const p of room.players.values()){
    if(p.hp<=0) continue;
    const i=p.input||{}, speed=i.shift?245:165; let mx=0,my=0;
    if(i.w)my--; if(i.s)my++; if(i.a)mx--; if(i.d)mx++;
    const l=Math.hypot(mx,my)||1, nx=p.x+(mx/l)*speed*dt, ny=p.y+(my/l)*speed*dt;
    if(!wallCollision(room,nx,p.y,15)) p.x=nx; if(!wallCollision(room,p.x,ny,15)) p.y=ny;
    p.angle = Number(i.angle || p.angle || 0);
    if(i.shoot && now-p.lastShot>220 && p.ammo>0){ p.lastShot=now; p.ammo--; room.bullets.push({id:makeId(),owner:p.id,x:p.x+Math.cos(p.angle)*24,y:p.y+Math.sin(p.angle)*24,vx:Math.cos(p.angle)*720,vy:Math.sin(p.angle)*720,life:.9}); }
    if(i.reload && p.ammo<=0 && p.reserve>0){ const add=Math.min(12-p.ammo,p.reserve); p.ammo+=add; p.reserve-=add; }
  }
  for(const b of room.bullets){ b.x+=b.vx*dt; b.y+=b.vy*dt; b.life-=dt; }
  room.bullets=room.bullets.filter(b=>b.life>0&&b.x>0&&b.y>0&&b.x<WORLD.w&&b.y<WORLD.h&&!wallCollision(room,b.x,b.y,3));
  for(const b of room.bullets){ for(const z of room.zombies){ const dx=z.x-b.x,dy=z.y-b.y; if(dx*dx+dy*dy<22*22){ z.hp-=30; b.life=-1; if(z.hp<=0){ const owner=room.players.get(b.owner); if(owner){ owner.score++; if(Math.random()<.3) owner.reserve+=6; } } break; } } }
  room.bullets=room.bullets.filter(b=>b.life>0); room.zombies=room.zombies.filter(z=>z.hp>0);
  for(const z of room.zombies){ const p=nearestPlayer(room,z.x,z.y); if(!p) continue; const dx=p.x-z.x,dy=p.y-z.y,dist=Math.hypot(dx,dy)||1; if(dist>20){ const nx=z.x+(dx/dist)*z.speed*dt, ny=z.y+(dy/dist)*z.speed*dt; if(!wallCollision(room,nx,z.y,14))z.x=nx; if(!wallCollision(room,z.x,ny,14))z.y=ny; } else { z.biteCooldown-=dt; if(z.biteCooldown<=0){ p.hp=Math.max(0,p.hp-8); z.biteCooldown=.65; } } }
}
function leaveRoom(ws){ const room=rooms.get(ws._roomCode); if(room){ const p=room.players.get(ws._id); room.players.delete(ws._id); if(p) broadcast(room,{type:"chat",text:`${p.name} left.`}); if(room.players.size===0) rooms.delete(room.code); } ws._roomCode=null; sockets.delete(ws._id); }

wss.on("connection", ws => {
  ws._id = makeId(); sockets.set(ws._id, ws); send(ws,{type:"hello",id:ws._id});
  ws.on("message", raw => {
    let msg; try{ msg=JSON.parse(raw); }catch{return;}
    if(msg.type==="createRoom"){ if(ws._roomCode) leaveRoom(ws); createRoom(ws,msg.name||"Host"); return; }
    if(msg.type==="joinRoom"){ const code=String(msg.code||"").trim().toUpperCase(); const room=rooms.get(code); if(!room){send(ws,{type:"error",text:"That invite code does not exist anymore."}); return;} if(ws._roomCode) leaveRoom(ws); addPlayer(room,ws,msg.name||"Player"); return; }
    const room=rooms.get(ws._roomCode), player=room&&room.players.get(ws._id); if(!room||!player) return;
    if(msg.type==="input"){ player.input=msg.input||{}; return; }
    if(msg.type==="buildWall"){ const x=Math.round(Number(msg.x)/40)*40, y=Math.round(Number(msg.y)/40)*40, dx=x-player.x,dy=y-player.y; if(dx*dx+dy*dy<125*125) room.world.walls.push({id:makeId(),x:x-20,y:y-20,w:40,h:40,hp:100}); return; }
    if(msg.type==="chat") broadcast(room,{type:"chat",text:`${player.name}: ${String(msg.text||"").slice(0,80)}`});
  });
  ws.on("close",()=>leaveRoom(ws));
});
let last=Date.now();
setInterval(()=>{ const now=Date.now(), dt=Math.min((now-last)/1000,.08); last=now; for(const room of rooms.values()){ updateRoom(room,dt); broadcast(room,{type:"state",state:publicState(room)}); } },50);
server.listen(PORT,()=>console.log(`Zombie game server running on port ${PORT}`));
