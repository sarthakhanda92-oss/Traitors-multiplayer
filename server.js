const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 21;
const MAX_MESSAGES = 3;
const STARTING_TRAITORS = 3;

const rooms = new Map();

const botNames = [
  "Alex","Maya","Leo","Nora","Ethan","Zara","Noah","Lina","Kai","Sofia",
  "Arjun","Emma","Ryan","Mia","Daniel","Ava","Sam","Chloe","Lucas","Ivy"
];

const botLines = [
  "I don't think we have enough evidence yet.",
  "I'm watching voting patterns more than personalities.",
  "Something about that accusation feels too convenient.",
  "I want to hear their explanation before voting.",
  "Who benefits if we eliminate this person?",
  "I have a theory, but I don't want to lock it in too early.",
  "The timing of that message is interesting.",
  "I think we're being pushed toward an easy target.",
  "I'm not convinced. Give me a stronger reason.",
  "I'm keeping my vote flexible."
];

const botAccusations = [
  "The argument feels inconsistent.",
  "They changed their position too quickly.",
  "They seem unusually certain without evidence.",
  "Their vote history doesn't line up with their explanation.",
  "They are steering the conversation too much."
];

function code() {
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function shuffle(a) {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [x[i], x[j]] = [x[j], x[i]];
  }
  return x;
}

function roomPublic(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    round: room.round,
    started: room.started,
    maxPlayers: MAX_PLAYERS,
    players: room.players.map(p => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      alive: p.alive,
      role: null,
      messagesLeft: room.messageCounts[p.id] === undefined
        ? MAX_MESSAGES
        : Math.max(0, MAX_MESSAGES - room.messageCounts[p.id])
    })),
    messages: room.publicMessages.slice(-80),
    murderResult: room.murderResult,
    eliminationResult: room.eliminationResult,
    winner: room.winner,
    phaseEndsAt: room.phaseEndsAt
  };
}

function emitRoom(room) {
  const publicState = roomPublic(room);
  io.to(room.code).emit("state", publicState);
  room.players.forEach(p => {
    if (p.socketId) {
      io.to(p.socketId).emit("identity", {
        playerId: p.id,
        role: room.started ? p.role : null,
        alive: p.alive
      });
    }
  });
}

function alivePlayers(room) {
  return room.players.filter(p => p.alive);
}

function aliveTraiters(room) {
  return alivePlayers(room).filter(p => p.role === "traitor");
}

function aliveFaithfuls(room) {
  return alivePlayers(room).filter(p => p.role === "faithful");
}

function resetMessages(room) {
  room.messageCounts = {};
  room.players.forEach(p => room.messageCounts[p.id] = 0);
}

function setPhase(room, phase, seconds = 60) {
  room.phase = phase;
  room.phaseEndsAt = Date.now() + seconds * 1000;
  resetMessages(room);
  emitRoom(room);
  schedulePhaseTimeout(room, seconds);
}

function schedulePhaseTimeout(room, seconds) {
  const roomCode = room.code;
  const expectedPhase = room.phase;
  setTimeout(() => {
    const r = rooms.get(roomCode);
    if (!r || r.phase !== expectedPhase || r.phaseEndsAt > Date.now() + 1000) return;
    advancePhase(r);
  }, seconds * 1000 + 250);
}

function addPublicMessage(room, player, text) {
  const clean = String(text || "").trim().slice(0, 500);
  if (!clean) return { ok:false, error:"Empty message." };
  if (!player.alive) return { ok:false, error:"You are eliminated." };
  const used = room.messageCounts[player.id] || 0;
  if (used >= MAX_MESSAGES) return { ok:false, error:"You have used all 3 messages for this chat." };
  room.messageCounts[player.id] = used + 1;
  room.publicMessages.push({
    playerId: player.id,
    playerName: player.name,
    text: clean,
    at: Date.now()
  });
  return { ok:true };
}

function addTraitorMessage(room, player, text) {
  const clean = String(text || "").trim().slice(0, 500);
  if (!clean) return { ok:false, error:"Empty message." };
  if (!player.alive || player.role !== "traitor") return { ok:false, error:"Only living traitors can use this chat." };
  const used = room.messageCounts[player.id] || 0;
  if (used >= MAX_MESSAGES) return { ok:false, error:"You have used all 3 messages for this chat." };
  room.messageCounts[player.id] = used + 1;
  room.traitorMessages.push({
    playerId: player.id,
    playerName: player.name,
    text: clean,
    at: Date.now()
  });
  return { ok:true };
}

function randomBotMessage(room, bot) {
  const text = Math.random() < 0.65
    ? botLines[Math.floor(Math.random() * botLines.length)]
    : botAccusations[Math.floor(Math.random() * botAccusations.length)];
  addPublicMessage(room, bot, text);
}

function botPublicChat(room) {
  const bots = alivePlayers(room).filter(p => p.isBot);
  shuffle(bots).slice(0, Math.max(1, Math.floor(bots.length * 0.55))).forEach(bot => {
    const messages = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < messages; i++) randomBotMessage(room, bot);
  });
}

function botTraitorChat(room) {
  const bots = aliveTraiters(room).filter(p => p.isBot);
  bots.forEach(bot => {
    const text = [
      "Keep the pressure away from us.",
      "I think we should remove a strong investigator.",
      "Don't make the murder too predictable.",
      "Let's avoid defending each other too strongly.",
      "Who seems to be organizing the faithfuls?"
    ][Math.floor(Math.random() * 5)];
    addTraitorMessage(room, bot, text);
  });
}

function chooseMurderTarget(room) {
  const faithfuls = aliveFaithfuls(room);
  if (!faithfuls.length) return null;
  // Basic bot traitor strategy: prefer players who have posted more public messages.
  const scores = faithfuls.map(p => ({
    p,
    score: (room.publicMessages.filter(m => m.playerId === p.id).length * 2)
      + Math.random() * 5
  }));
  scores.sort((a,b) => b.score - a.score);
  return scores[0].p;
}

function performBotMurderVotes(room) {
  const traitors = aliveTraiters(room);
  if (!traitors.length) return;
  const target = chooseMurderTarget(room);
  if (!target) return;
  room.murderVotes = {};
  traitors.forEach(t => room.murderVotes[t.id] = target.id);
  resolveMurder(room);
}

function resolveMurder(room) {
  const counts = {};
  Object.values(room.murderVotes).forEach(target => {
    counts[target] = (counts[target] || 0) + 1;
  });
  const max = Math.max(...Object.values(counts));
  const candidates = Object.keys(counts).filter(k => counts[k] === max);
  const targetId = candidates[Math.floor(Math.random() * candidates.length)];
  const target = room.players.find(p => p.id === targetId);
  if (!target || !target.alive) return;
  target.alive = false;
  room.murderResult = `${target.name} was murdered during the night.`;
  room.phase = "murderReveal";
  room.phaseEndsAt = Date.now() + 4 * 1000;
  resetMessages(room);
  emitRoom(room);
  setTimeout(() => {
    const r = rooms.get(room.code);
    if (r && r.phase === "murderReveal") advancePhase(r);
  }, 4250);
}

function performBotEliminationVotes(room) {
  const alive = alivePlayers(room);
  const candidates = alive.filter(p => p.alive);
  const votes = {};
  candidates.forEach(c => votes[c.id] = 0);

  alive.filter(p => p.isBot).forEach(bot => {
    const suspected = candidates.filter(c => c.id !== bot.id);
    // Bots have a modest role-aware probability: they are not perfect.
    let target;
    const traiters = suspected.filter(p => p.role === "traitor");
    if (traiters.length && Math.random() < 0.55) {
      target = traiters[Math.floor(Math.random() * traiters.length)];
    } else {
      target = suspected[Math.floor(Math.random() * suspected.length)];
    }
    votes[target.id]++;
  });

  // Human votes are added when their clients submit them.
  room.botVotes = votes;
}

function resolveElimination(room) {
  const alive = alivePlayers(room);
  const votes = {...room.botVotes, ...room.humanVotes};
  const counts = {};
  alive.forEach(p => counts[p.id] = 0);
  Object.values(votes).forEach(targetId => {
    if (counts[targetId] !== undefined) counts[targetId]++;
  });

  // If a human did not vote, they abstain.
  const max = Math.max(...Object.values(counts));
  const candidates = Object.keys(counts).filter(id => counts[id] === max);
  const eliminatedId = candidates[Math.floor(Math.random() * candidates.length)];
  const eliminated = room.players.find(p => p.id === eliminatedId);
  eliminated.alive = false;

  const roleText = eliminated.role === "traitor" ? "TRAITOR" : "FAITHFUL";
  room.eliminationResult = `${eliminated.name} was eliminated. They were a ${roleText}.`;
  room.lastEliminatedRole = eliminated.role;
  room.phase = "eliminationReveal";
  room.phaseEndsAt = Date.now() + 3.5 * 1000;
  emitRoom(room);

  setTimeout(() => {
    const r = rooms.get(room.code);
    if (r && r.phase === "eliminationReveal") advancePhase(r);
  }, 3750);
}

function checkWinner(room) {
  const alive = alivePlayers(room);
  const traitors = alive.filter(p => p.role === "traitor");
  const faithfuls = alive.filter(p => p.role === "faithful");

  if (traitors.length === 0) {
    room.phase = "finished";
    room.winner = "faithfuls";
    room.phaseEndsAt = null;
    emitRoom(room);
    return true;
  }

  if (faithfuls.length === 0 || traitors.length >= faithfuls.length) {
    room.phase = "finished";
    room.winner = "traitors";
    room.phaseEndsAt = null;
    emitRoom(room);
    return true;
  }

  return false;
}

function advancePhase(room) {
  if (checkWinner(room)) return;

  room.humanVotes = {};
  room.botVotes = {};
  room.murderVotes = {};
  room.murderResult = null;
  room.eliminationResult = null;

  if (room.phase === "traitorChat") {
    botTraitorChat(room);
    setPhase(room, "murderVote", 45);
    setTimeout(() => {
      const r = rooms.get(room.code);
      if (r && r.phase === "murderVote") performBotMurderVotes(r);
    }, 2500);
    return;
  }

  if (room.phase === "murderVote") {
    return;
  }

  if (room.phase === "murderReveal") {
    setPhase(room, "publicChat2", 60);
    setTimeout(() => {
      const r = rooms.get(room.code);
      if (r && r.phase === "publicChat2") {
        botPublicChat(r);
        setPhase(r, "eliminationVote", 45);
        setTimeout(() => {
          const rr = rooms.get(room.code);
          if (rr && rr.phase === "eliminationVote") {
            performBotEliminationVotes(rr);
            // If all living humans have voted or after timeout, resolve.
            resolveElimination(rr);
          }
        }, 2500);
      }
    }, 250);
    return;
  }

  if (room.phase === "publicChat1") {
    botPublicChat(room);
    setPhase(room, "traitorChat", 60);
    return;
  }

  if (room.phase === "eliminationVote") {
    return;
  }

  if (room.phase === "eliminationReveal") {
    if (checkWinner(room)) return;
    room.round++;
    setPhase(room, "publicChat1", 60);
    setTimeout(() => {
      const r = rooms.get(room.code);
      if (r && r.phase === "publicChat1") botPublicChat(r);
    }, 1000);
    return;
  }

  // Start next normal round.
  room.round++;
  setPhase(room, "publicChat1", 60);
  setTimeout(() => {
    const r = rooms.get(room.code);
    if (r && r.phase === "publicChat1") botPublicChat(r);
  }, 1000);
}

function startGame(room) {
  if (room.started) return;
  const players = room.players;
  if (players.length < 1) return;

  const ids = shuffle(players.map(p => p.id));
  const traitorIds = new Set(ids.slice(0, Math.min(STARTING_TRAITORS, ids.length)));

  players.forEach(p => {
    p.role = traitorIds.has(p.id) ? "traitor" : "faithful";
    p.alive = true;
  });

  room.started = true;
  room.round = 1;
  room.winner = null;
  room.murderResult = null;
  room.eliminationResult = null;
  room.publicMessages = [];
  room.traitorMessages = [];
  setPhase(room, "publicChat1", 60);
  setTimeout(() => {
    const r = rooms.get(room.code);
    if (r && r.phase === "publicChat1") botPublicChat(r);
  }, 1000);
}

function addBots(room) {
  const usedNames = new Set(room.players.map(p => p.name));
  for (let i = 0; room.players.length < MAX_PLAYERS; i++) {
    let name = botNames[i % botNames.length];
    let suffix = 2;
    while (usedNames.has(name)) name = `${botNames[i % botNames.length]} ${suffix++}`;
    usedNames.add(name);
    room.players.push({
      id: `bot-${crypto.randomUUID()}`,
      name,
      isBot: true,
      socketId: null,
      alive: true,
      role: null
    });
  }
}

io.on("connection", socket => {
  socket.on("createRoom", ({name}) => {
    const playerName = String(name || "Player").trim().slice(0, 24) || "Player";
    let roomCode = code();
    while (rooms.has(roomCode)) roomCode = code();

    const player = {
      id: crypto.randomUUID(),
      name: playerName,
      isBot: false,
      socketId: socket.id,
      alive: true,
      role: null
    };

    const room = {
      code: roomCode,
      hostId: player.id,
      started: false,
      round: 0,
      phase: "lobby",
      phaseEndsAt: null,
      players: [player],
      messageCounts: {},
      publicMessages: [],
      traitorMessages: [],
      murderVotes: {},
      humanVotes: {},
      botVotes: {},
      murderResult: null,
      eliminationResult: null,
      winner: null,
      lastEliminatedRole: null
    };

    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.data.playerId = player.id;
    socket.emit("created", {code: roomCode});
    emitRoom(room);
  });

  socket.on("joinRoom", ({code, name}) => {
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room) return socket.emit("errorMessage", "Room not found.");
    if (room.started) return socket.emit("errorMessage", "Game already started.");
    if (room.players.length >= MAX_PLAYERS) return socket.emit("errorMessage", "Room is full.");

    const playerName = String(name || "Player").trim().slice(0, 24) || "Player";
    if (room.players.some(p => p.name.toLowerCase() === playerName.toLowerCase()))
      return socket.emit("errorMessage", "That name is already taken.");

    const player = {
      id: crypto.randomUUID(),
      name: playerName,
      isBot: false,
      socketId: socket.id,
      alive: true,
      role: null
    };

    room.players.push(player);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.data.playerId = player.id;
    emitRoom(room);
  });

  socket.on("fillBots", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.data.playerId || room.started) return;
    addBots(room);
    emitRoom(room);
  });

  socket.on("startGame", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.data.playerId || room.started) return;
    addBots(room);
    startGame(room);
  });

  socket.on("chat", ({text}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.find(p => p.id === socket.data.playerId);
    if (!player) return;

    if (!["publicChat1","publicChat2"].includes(room.phase))
      return socket.emit("errorMessage", "Public chat is closed.");

    const result = addPublicMessage(room, player, text);
    if (!result.ok) socket.emit("errorMessage", result.error);
    else emitRoom(room);
  });

  socket.on("traitorChat", ({text}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.find(p => p.id === socket.data.playerId);
    if (!player) return;

    if (room.phase !== "traitorChat")
      return socket.emit("errorMessage", "Traitor chat is closed.");

    const result = addTraitorMessage(room, player, text);
    if (!result.ok) socket.emit("errorMessage", result.error);
    else {
      // Only traitors receive the traitor chat contents through a private event.
      aliveTraiters(room).forEach(t => {
        if (t.socketId) io.to(t.socketId).emit("traitorChatUpdate", room.traitorMessages.slice(-50));
      });
      emitRoom(room);
    }
  });

  socket.on("murderVote", ({targetId}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== "murderVote") return;
    const voter = room.players.find(p => p.id === socket.data.playerId);
    const target = room.players.find(p => p.id === targetId);
    if (!voter || !target || !voter.alive || voter.role !== "traitor" || !target.alive || target.role !== "faithful")
      return socket.emit("errorMessage", "Invalid murder vote.");

    room.murderVotes[voter.id] = target.id;
    const traitors = aliveTraiters(room);
    if (traitors.every(t => room.murderVotes[t.id])) resolveMurder(room);
  });

  socket.on("eliminationVote", ({targetId}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.phase !== "eliminationVote") return;
    const voter = room.players.find(p => p.id === socket.data.playerId);
    const target = room.players.find(p => p.id === targetId);
    if (!voter || !target || !voter.alive || !target.alive || voter.id === target.id)
      return socket.emit("errorMessage", "Invalid elimination vote.");

    room.humanVotes[voter.id] = target.id;
    const humansAlive = alivePlayers(room).filter(p => !p.isBot);
    if (humansAlive.every(p => room.humanVotes[p.id])) resolveElimination(room);
  });

  socket.on("leaveRoom", () => {
    socket.disconnect(true);
  });

  socket.on("disconnect", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.find(p => p.id === socket.data.playerId);
    if (player) player.socketId = null;
    emitRoom(room);
  });
});

server.listen(PORT, () => {
  console.log(`Traitors server running on port ${PORT}`);
});
