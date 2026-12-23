const WIN_LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

const ROOM_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_TTL_MS = 30 * 60 * 1000;
const rooms = (globalThis.__TTT_ROOMS__ ||= new Map());

function pruneRooms() {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (!room || now - (room.lastUpdated || 0) > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_CHARSET[Math.floor(Math.random() * ROOM_CHARSET.length)];
  }
  return code;
}

function normalizeCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function sanitizeName(raw, fallback) {
  const trimmed = String(raw || '').trim().slice(0, 20);
  return trimmed || fallback;
}

function checkWinner(board) {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a], line };
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { winner: 'draw', line: [] };
  }
  return { winner: null, line: [] };
}

function sanitizeClientRoom(code, raw) {
  if (!raw || typeof raw !== 'object' || normalizeCode(raw.code) !== code) {
    return null;
  }
  if (typeof raw.version !== 'number' || !Array.isArray(raw.board) || raw.board.length !== 9) {
    return null;
  }
  const board = raw.board.map((c) => (c === 'X' || c === 'O' ? c : null));
  const scores = {
    X: Number.isFinite(raw.scores?.X) ? Math.max(0, Math.floor(raw.scores.X)) : 0,
    O: Number.isFinite(raw.scores?.O) ? Math.max(0, Math.floor(raw.scores.O)) : 0,
    draws: Number.isFinite(raw.scores?.draws) ? Math.max(0, Math.floor(raw.scores.draws)) : 0,
  };
  const round = Number.isInteger(raw.round) && raw.round >= 1 ? raw.round : 1;
  const currentTurn = raw.currentTurn === 'O' ? 'O' : 'X';
  const winner = raw.winner === 'X' || raw.winner === 'O' || raw.winner === 'draw' ? raw.winner : null;
  const winningLine = Array.isArray(raw.winningLine)
    ? raw.winningLine.filter((n) => Number.isInteger(n) && n >= 0 && n < 9).slice(0, 3)
    : [];
  const lastReaction =
    raw.lastReaction && typeof raw.lastReaction === 'object' && raw.lastReaction.id
      ? {
          id: String(raw.lastReaction.id).slice(0, 40),
          senderSymbol: raw.lastReaction.senderSymbol === 'O' ? 'O' : 'X',
          senderName: sanitizeName(raw.lastReaction.senderName, 'Opponent'),
          text: String(raw.lastReaction.text || '').slice(0, 24),
        }
      : null;

  return {
    code,
    version: raw.version,
    hostId: raw.hostId ? String(raw.hostId).slice(0, 64) : null,
    hostName: sanitizeName(raw.hostName, 'Host'),
    guestId: raw.guestId ? String(raw.guestId).slice(0, 64) : null,
    guestName: sanitizeName(raw.guestName, 'Opponent'),
    board,
    round,
    currentTurn,
    winner,
    winningLine,
    scores,
    lastReaction,
    lastUpdated: Date.now(),
  };
}

function hydrateRoom(code, clientRoom) {
  const existing = rooms.get(code) || null;
  const cleanClient = sanitizeClientRoom(code, clientRoom);
  if (!existing && cleanClient) {
    rooms.set(code, cleanClient);
    return cleanClient;
  }
  if (existing && cleanClient && cleanClient.version > existing.version) {
    rooms.set(code, cleanClient);
    return cleanClient;
  }
  return existing;
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string') {
    return req.body ? JSON.parse(req.body) : {};
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    res.end('');
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' });
    return;
  }

  pruneRooms();

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { ok: false, error: 'INVALID_JSON', message: 'Invalid JSON payload.' });
    return;
  }

  const action = String(body.action || '');
  const playerId = String(body.playerId || '').trim().slice(0, 64);
  const playerName = body.playerName;
  let code = normalizeCode(body.code);

  if (!playerId) {
    sendJson(res, 400, { ok: false, error: 'MISSING_PLAYER_ID', message: 'Missing playerId.' });
    return;
  }

  if (action === 'create') {
    const existing = code ? rooms.get(code) : null;
    if (!code || code.length < 4 || (existing && existing.hostId !== playerId && Date.now() - existing.lastUpdated < 120_000)) {
      do {
        code = generateRoomCode();
      } while (rooms.has(code));
    }

    const room = {
      code,
      version: 1,
      hostId: playerId,
      hostName: sanitizeName(playerName, 'Host'),
      guestId: null,
      guestName: 'Opponent',
      board: Array(9).fill(null),
      round: 1,
      currentTurn: 'X',
      winner: null,
      winningLine: [],
      scores: { X: 0, O: 0, draws: 0 },
      lastReaction: null,
      lastUpdated: Date.now(),
    };
    rooms.set(code, room);
    sendJson(res, 200, { ok: true, symbol: 'X', room });
    return;
  }

  if (!code || code.length < 4) {
    sendJson(res, 400, { ok: false, error: 'INVALID_CODE', message: 'Enter a valid 6-character room code.' });
    return;
  }

  if (action === 'join') {
    const room = rooms.get(code);
    if (!room) {
      sendJson(res, 404, {
        ok: false,
        error: 'ROOM_NOT_FOUND',
        message: 'Room not found or expired. Check the room code.',
      });
      return;
    }

    if (room.hostId === playerId) {
      room.hostName = sanitizeName(playerName, room.hostName);
      room.lastUpdated = Date.now();
      sendJson(res, 200, { ok: true, symbol: 'X', room });
      return;
    }

    if (!room.guestId || room.guestId === playerId) {
      room.guestId = playerId;
      room.guestName = sanitizeName(playerName, 'Guest');
      room.version += 1;
      room.lastUpdated = Date.now();
      sendJson(res, 200, { ok: true, symbol: 'O', room });
      return;
    }

    sendJson(res, 409, {
      ok: false,
      error: 'ROOM_FULL',
      message: 'This room already has 2 players.',
    });
    return;
  }

  if (action === 'sync') {
    const room = hydrateRoom(code, body.clientRoom);
    if (!room) {
      sendJson(res, 404, { ok: false, error: 'ROOM_NOT_FOUND', message: 'Room not found.' });
      return;
    }
    if (typeof playerName === 'string' && playerName.trim()) {
      const cleanName = sanitizeName(playerName, '');
      if (cleanName && playerId === room.hostId && room.hostName !== cleanName) {
        room.hostName = cleanName;
        room.version += 1;
      } else if (cleanName && playerId === room.guestId && room.guestName !== cleanName) {
        room.guestName = cleanName;
        room.version += 1;
      }
    }
    room.lastUpdated = Date.now();
    sendJson(res, 200, { ok: true, room });
    return;
  }

  if (action === 'move') {
    const room = hydrateRoom(code, body.clientRoom);
    if (!room) {
      sendJson(res, 404, { ok: false, error: 'ROOM_NOT_FOUND', message: 'Room expired.' });
      return;
    }
    const index = Number(body.index);
    const symbol = playerId === room.hostId ? 'X' : playerId === room.guestId ? 'O' : null;
    if (
      !symbol ||
      !room.hostId ||
      !room.guestId ||
      room.winner ||
      room.currentTurn !== symbol ||
      !Number.isInteger(index) ||
      index < 0 ||
      index > 8 ||
      room.board[index] !== null
    ) {
      sendJson(res, 200, { ok: true, room });
      return;
    }

    room.board[index] = symbol;
    const result = checkWinner(room.board);
    if (result.winner) {
      room.winner = result.winner;
      room.winningLine = result.line;
      if (result.winner === 'draw') {
        room.scores.draws += 1;
      } else {
        room.scores[result.winner] += 1;
      }
    } else {
      room.currentTurn = symbol === 'X' ? 'O' : 'X';
    }
    room.version += 1;
    room.lastUpdated = Date.now();
    sendJson(res, 200, { ok: true, room });
    return;
  }

  if (action === 'rematch') {
    const room = hydrateRoom(code, body.clientRoom);
    if (!room) {
      sendJson(res, 404, { ok: false, error: 'ROOM_NOT_FOUND', message: 'Room expired.' });
      return;
    }
    if (playerId !== room.hostId && playerId !== room.guestId) {
      sendJson(res, 403, { ok: false, error: 'FORBIDDEN', message: 'Not a member of this room.' });
      return;
    }
    room.round += 1;
    room.board = Array(9).fill(null);
    room.currentTurn = room.round % 2 === 1 ? 'X' : 'O';
    room.winner = null;
    room.winningLine = [];
    room.version += 1;
    room.lastUpdated = Date.now();
    sendJson(res, 200, { ok: true, room });
    return;
  }

  if (action === 'reaction') {
    const room = hydrateRoom(code, body.clientRoom);
    if (!room) {
      sendJson(res, 404, { ok: false, error: 'ROOM_NOT_FOUND', message: 'Room expired.' });
      return;
    }
    const senderSymbol = playerId === room.hostId ? 'X' : playerId === room.guestId ? 'O' : null;
    if (!senderSymbol) {
      sendJson(res, 403, { ok: false, error: 'FORBIDDEN', message: 'Not a member of this room.' });
      return;
    }
    const text = String(body.text || '').trim().slice(0, 24);
    if (text) {
      room.lastReaction = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        senderSymbol,
        senderName: senderSymbol === 'X' ? room.hostName : room.guestName,
        text,
      };
      room.version += 1;
      room.lastUpdated = Date.now();
    }
    sendJson(res, 200, { ok: true, room });
    return;
  }

  sendJson(res, 400, { ok: false, error: 'UNKNOWN_ACTION', message: `Unknown action: ${action}` });
}
