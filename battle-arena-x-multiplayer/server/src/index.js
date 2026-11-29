import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT || 8787);
const TICK_HZ = 20;
const TICK_MS = 1000 / TICK_HZ;
const MAX_PLAYERS = 12;
const rooms = new Map();
const clients = new Map();
const queue = new Set();
const weapons = ['ak', 'tac', 'bolt', 'dmr', 'pump', 'smg', 'pistol', 'lmg'];
const weaponStats = {
  ak: { damage: 30, mag: 30, reserve: 120, rpm: 600 }, tac: { damage: 25, mag: 30, reserve: 150, rpm: 760 },
  bolt: { damage: 90, mag: 5, reserve: 30, rpm: 55 }, dmr: { damage: 48, mag: 12, reserve: 60, rpm: 260 },
  pump: { damage: 12, mag: 6, reserve: 42, rpm: 75 }, smg: { damage: 19, mag: 32, reserve: 160, rpm: 900 },
  pistol: { damage: 22, mag: 15, reserve: 75, rpm: 420 }, lmg: { damage: 27, mag: 60, reserve: 240, rpm: 650 }
};
const now = () => Date.now();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : 0));
const code = () => randomBytes(3).toString('hex').toUpperCase();
const send = (ws, obj) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); };
const broadcast = (room, obj) => room.players.forEach(p => send(p.ws, obj));
const cleanName = v => String(v || 'Guest').replace(/[<>\r\n]/g, '').trim().slice(0, 20) || 'Guest';

function roomView(room) {
  return {
    code: room.code, hostId: room.hostId, phase: room.phase,
    settings: room.settings,
    players: room.players.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, team: p.team, kills: p.kills, deaths: p.deaths, connected: true, signedIn: false, ready: true })),
    scores: room.scores, endsAt: room.endsAt
  };
}
function announceRoom(room) { broadcast(room, { t: 'room', room: roomView(room) }); }
function sendError(ws, msg) { send(ws, { t: 'err', msg }); }
function findRoom(client) { return client.roomCode ? rooms.get(client.roomCode) : null; }
function makePlayer(client) {
  return {
    id: client.id, ws: client.ws, name: client.name, avatar: client.avatar, team: 0,
    x: (Math.random() - .5) * 8, y: 0, z: (Math.random() - .5) * 8, vx: 0, vy: 0, vz: 0,
    yaw: Math.random() * Math.PI * 2, pitch: 0, height: 1.7, onGround: true,
    crouching: false, sprinting: false, jumpHeld: false, alive: true, hp: 100,
    weapon: 'tac', ammo: { tac: [30, 150] }, ack: 0, lastInput: now(),
    lastShot: 0, respawnAt: 0, reloadingUntil: 0, kills: 0, deaths: 0, ws: client.ws
  };
}
function createRoom(client, settings = {}) {
  let roomCode; do { roomCode = code(); } while (rooms.has(roomCode));
  const max = clamp(settings.maxPlayers ?? 8, 2, MAX_PLAYERS);
  const room = {
    code: roomCode, hostId: client.id, phase: 'lobby', players: [],
    settings: {
      mode: ['ffa', 'tdm'].includes(settings.mode) ? settings.mode : 'tdm',
      map: String(settings.map || 'city'), killLimit: clamp(settings.killLimit ?? 30, 1, 200),
      timeLimit: clamp(settings.timeLimit ?? 600, 60, 3600), maxPlayers: max,
      isPrivate: settings.isPrivate !== false, unlimitedAmmo: !!settings.unlimitedAmmo
    }, scores: [0, 0], endsAt: 0, startedAt: 0, lastTick: now(), events: []
  };
  rooms.set(roomCode, room); joinRoom(client, room); return room;
}
function joinRoom(client, room) {
  if (room.phase !== 'lobby' || room.players.length >= room.settings.maxPlayers) return sendError(client.ws, 'Room is full or the match has already started.');
  leaveRoom(client, false);
  const p = makePlayer(client);
  p.team = room.players.length % 2;
  room.players.push(p); client.roomCode = room.code; client.player = p;
  announceRoom(room);
}
function leaveRoom(client, notify = true) {
  const room = findRoom(client); if (!room) return;
  room.players = room.players.filter(p => p.id !== client.id);
  client.roomCode = null; client.player = null;
  if (!room.players.length) rooms.delete(room.code);
  else {
    if (room.hostId === client.id) room.hostId = room.players[0].id;
    announceRoom(room);
  }
  if (notify) send(client.ws, { t: 'left' });
}
function startRoom(room, client) {
  if (room.hostId !== client.id) return sendError(client.ws, 'Only the room host can start the match.');
  if (room.players.length < 2) return sendError(client.ws, 'At least two players are required.');
  room.phase = 'playing'; room.startedAt = now(); room.endsAt = room.startedAt + room.settings.timeLimit * 1000;
  room.players.forEach((p, i) => { p.x = (i % 2 ? 1 : -1) * (8 + Math.random() * 4); p.y = 0; p.z = (Math.random() - .5) * 12; p.alive = true; p.hp = 100; p.respawnAt = 0; });
  announceRoom(room);
  room.players.forEach(p => send(p.ws, { t: 'room', room: roomView(room) }));
}
function spawn(p) {
  p.x = (p.team ? 1 : -1) * (8 + Math.random() * 4); p.y = 0; p.z = (Math.random() - .5) * 12;
  p.vx = p.vy = p.vz = 0; p.hp = 100; p.alive = true; p.respawnAt = 0;
  p.ammo[p.weapon] = [weaponStats[p.weapon].mag, weaponStats[p.weapon].reserve];
  return { t: 'spawn', id: p.id, pos: [p.x, p.y, p.z], yaw: p.yaw };
}
function finish(room) {
  room.phase = 'ended';
  const ranked = [...room.players].sort((a, b) => b.kills - a.kills);
  const winner = ranked[0];
  const result = { winnerId: winner?.id ?? null, winnerTeam: room.settings.mode === 'tdm' ? (room.scores[0] === room.scores[1] ? -1 : room.scores[0] > room.scores[1] ? 0 : 1) : -1,
    scores: room.scores, players: ranked.map(p => ({ id: p.id, name: p.name, kills: p.kills, deaths: p.deaths, won: p.id === winner?.id, xp: p.kills * 10 })) };
  broadcast(room, { t: 'end', result, nextAt: now() + 10000 });
  setTimeout(() => { if (rooms.get(room.code) === room) { room.phase = 'lobby'; room.players.forEach(p => { p.kills = 0; p.deaths = 0; }); room.scores = [0, 0]; announceRoom(room); } }, 10000).unref?.();
}
function processInput(client, msg) {
  const room = findRoom(client), p = client.player;
  if (!room || room.phase !== 'playing' || !p || !Array.isArray(msg.i)) return;
  let seq = Number(msg.s) || p.ack + 1;
  for (const row of msg.i.slice(0, 8)) {
    if (!Array.isArray(row) || row.length < 5) continue;
    p.ack = Math.max(p.ack, seq++);
    const mx = clamp(row[0], -1, 1), mz = clamp(row[1], -1, 1);
    p.yaw = clamp(row[2], -1000, 1000); p.pitch = clamp(row[3], -1.6, 1.6);
    const flags = Number(row[4]) | 0;
    p.crouching = !!(flags & 4); p.sprinting = !!(flags & 2); p.jumpHeld = !!(flags & 1);
    const speed = p.sprinting ? 7.4 : p.crouching ? 2.4 : 5.2;
    const len = Math.hypot(mx, mz) || 1;
    const forwardX = Math.sin(p.yaw), forwardZ = -Math.cos(p.yaw);
    const rightX = Math.cos(p.yaw), rightZ = Math.sin(p.yaw);
    const dx = (rightX * mx + forwardX * mz) / len;
    const dz = (rightZ * mx + forwardZ * mz) / len;
    p.vx = dx * speed; p.vz = dz * speed;
    p.x = clamp(p.x + p.vx * .05, -48, 48); p.z = clamp(p.z + p.vz * .05, -48, 48);
    if (p.jumpHeld && p.onGround) { p.vy = 6.2; p.onGround = false; }
    p.vy = Math.max(-22, p.vy - 9.8 * .05); p.y += p.vy * .05;
    if (p.y <= 0) { p.y = 0; p.vy = 0; p.onGround = true; }
    p.height = p.crouching ? 1.05 : 1.7; p.lastInput = now();
  }
}
function processFire(client, msg) {
  const room = findRoom(client), p = client.player;
  if (!room || room.phase !== 'playing' || !p?.alive) return;
  const w = weapons.includes(msg.w) ? msg.w : p.weapon, stats = weaponStats[w];
  const t = now(); if (t - p.lastShot < 60000 / stats.rpm * .75) return;
  p.lastShot = t; p.weapon = w;
  const ammo = p.ammo[w] || (p.ammo[w] = [stats.mag, stats.reserve]);
  if (ammo[0] <= 0 && !room.settings.unlimitedAmmo) return;
  if (!room.settings.unlimitedAmmo) ammo[0]--;
  const origin = Array.isArray(msg.o) ? msg.o.slice(0, 3).map(Number) : [p.x, p.y + 1.4, p.z];
  const dir = Array.isArray(msg.d) ? msg.d.slice(0, 3).map(Number) : [0, 0, -1];
  const end = [origin[0] + dir[0] * 200, origin[1] + dir[1] * 200, origin[2] + dir[2] * 200];
  const event = { k: 'shot', id: p.id, w, o: origin, e: [end] };
  room.events.push(event);
  // Basic server-side hit validation against other players. A full physics/anti-cheat
  // collision model requires the original editable game source and map collision data.
  let target = null, best = 200;
  for (const q of room.players) {
    if (q.id === p.id || !q.alive || (room.settings.mode === 'tdm' && q.team === p.team)) continue;
    const vx = q.x - origin[0], vy = q.y + .9 - origin[1], vz = q.z - origin[2];
    const along = vx * dir[0] + vy * dir[1] + vz * dir[2];
    if (along < 0 || along > best) continue;
    const dist = Math.hypot(vx - along * dir[0], vy - along * dir[1], vz - along * dir[2]);
    if (dist < .9) { best = along; target = q; }
  }
  if (target) {
    target.hp -= stats.damage;
    room.events.push({ k: 'hit', target: target.id, from: origin, _to: target.id });
    room.events.push({ k: 'confirm', zone: 'torso', kill: target.hp <= 0, _to: p.id });
    if (target.hp <= 0) {
      p.kills++; target.deaths++; target.alive = false; target.respawnAt = now() + 3000;
      if (room.settings.mode === 'tdm') room.scores[p.team]++;
      room.events.push({ k: 'kill', killer: p.id, victim: target.id, w, head: false });
      announceRoom(room);
      if (room.settings.mode === 'tdm' ? room.scores[p.team] >= room.settings.killLimit : p.kills >= room.settings.killLimit) finish(room);
    }
  }
}
function snapshot(room, p, events) {
  const wi = Math.max(0, weapons.indexOf(p.weapon));
  const ammo = p.ammo[p.weapon] || [weaponStats[p.weapon].mag, weaponStats[p.weapon].reserve];
  const flags = (p.onGround ? 1 : 0) | (p.crouching ? 2 : 0) | (p.sprinting ? 4 : 0) | (p.jumpHeld ? 8 : 0) | (p.alive ? 16 : 0);
  const time = now();
  const me = [p.x, p.y, p.z, p.vx, p.vy, p.vz, p.height, 0, 0, flags, p.hp, wi, ammo[0], ammo[1], Math.max(0, p.reloadingUntil - time), Math.max(0, p.respawnAt - time)];
  const others = room.players.map(q => [q.id, q.x, q.y, q.z, q.yaw, q.pitch, q.height,
    (q.alive ? 1 : 0) | (q.crouching ? 2 : 0) | (q.sprinting ? 4 : 0) | (q.onGround ? 16 : 0), weapons.indexOf(q.weapon), 0, q.hp]);
  const visibleEvents = events.filter(e => !e._to || e._to === p.id).map(({ _to, ...e }) => e);
  return { t: 'snap', time, ack: p.ack, me, p: others, ev: visibleEvents };
}
function handle(client, msg) {
  const ws = client.ws;
  if (!msg || typeof msg.t !== 'string') return;
  switch (msg.t) {
    case 'hello': {
      if (msg.v !== 5) return sendError(ws, 'Unsupported game protocol. This server requires protocol v5.');
      client.name = cleanName(msg.name); client.avatar = clamp(msg.avatar, 0, 7); client.ready = true;
      send(ws, { t: 'welcome', id: client.id, session: client.session, signedIn: false, serverTime: now() });
      if (msg.resume) { const room = [...rooms.values()].find(r => r.players.some(p => p.id === client.id)); if (room) { client.roomCode = room.code; client.player = room.players.find(p => p.id === client.id); client.player.ws = ws; announceRoom(room); } }
      break;
    }
    case 'ping': send(ws, { t: 'pong', c: msg.c, s: now() }); break;
    case 'create': createRoom(client, msg.settings || {}); break;
    case 'join': { const room = rooms.get(String(msg.code || '').toUpperCase()); room ? joinRoom(client, room) : sendError(ws, 'Room code not found.'); break; }
    case 'quick': {
      let room = [...rooms.values()].find(r => r.phase === 'lobby' && !r.settings.isPrivate && r.players.length < r.settings.maxPlayers);
      if (!room) room = createRoom(client, { mode: 'tdm', map: 'city', isPrivate: false, maxPlayers: 8 });
      else joinRoom(client, room);
      if (room && room.players.length >= 2 && room.phase === 'lobby') startRoom(room, { id: room.hostId });
      break;
    }
    case 'start': { const room = findRoom(client); if (room) startRoom(room, client); break; }
    case 'leave': leaveRoom(client); break;
    case 'in': processInput(client, msg); break;
    case 'fire': processFire(client, msg); break;
    case 'switch': { const p = client.player; if (p && weapons.includes(msg.w)) { p.weapon = msg.w; p.ammo[p.weapon] ||= [weaponStats[p.weapon].mag, weaponStats[p.weapon].reserve]; } break; }
    case 'reload': { const p = client.player; if (p) { const st = weaponStats[p.weapon], a = p.ammo[p.weapon] || [st.mag, st.reserve]; if (a[0] < st.mag && a[1] > 0) { const n = Math.min(st.mag - a[0], a[1]); a[0] += n; a[1] -= n; p.reloadingUntil = now() + 1800; const r = findRoom(client); if (r) r.events.push({ k: 'reload', id: p.id, w: p.weapon }); } } break; }
    default: break;
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, service: 'Battle Arena X multiplayer', protocol: 5, rooms: rooms.size, players: clients.size })); return; }
  res.writeHead(404); res.end('Not found');
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/ws' && req.url !== '/') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});
wss.on('connection', ws => {
  const client = { id: randomUUID(), session: randomUUID(), ws, name: 'Guest', avatar: 0, roomCode: null, player: null, ready: false };
  clients.set(client.id, client);
  ws.on('message', raw => {
    if (raw.length > 64 * 1024) return ws.close(1009, 'Message too large');
    try { handle(client, JSON.parse(raw.toString())); } catch (err) { console.error('message error:', err); sendError(ws, 'Invalid multiplayer message.'); }
  });
  ws.on('close', () => { leaveRoom(client, false); clients.delete(client.id); queue.delete(client.id); });
  ws.on('error', err => console.error('websocket error:', err.message));
});
setInterval(() => {
  const t = now();
  for (const room of rooms.values()) {
    if (room.phase !== 'playing') continue;
    if (t >= room.endsAt) { finish(room); continue; }
    for (const p of room.players) {
      if (!p.alive && p.respawnAt && t >= p.respawnAt) room.events.push(spawn(p));
    }
    const events = room.events.splice(0, 100);
    for (const p of room.players) send(p.ws, snapshot(room, p, events));
  }
}, TICK_MS).unref();
server.listen(PORT, '0.0.0.0', () => console.log(`Battle Arena X server listening on ${PORT}`));
