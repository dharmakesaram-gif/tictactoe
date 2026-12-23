import './style.css';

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
const REACTIONS = ['🔥', '👏', 'GG!', 'Nice move!', 'Rematch?'];
const POLL_INTERVAL_MS = 700;

// Unique in-memory ID per browser tab so two tabs in the same browser play as distinct players
const PLAYER_ID = `p_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

const state = {
  mode: 'online', // 'online' | 'local' | 'ai'
  board: Array(9).fill(null),
  round: 1,
  currentTurn: 'X',
  winner: null, // 'X' | 'O' | 'draw' | null
  winningLine: [],
  scores: { X: 0, O: 0, draws: 0 },

  // Online multiplayer state
  playerName: 'Player',
  opponentName: 'Opponent',
  mySymbol: null, // 'X' (host) | 'O' (guest)
  roomCode: '',
  roomVersion: 0,
  serverRoom: null,
  lastSeenReactionId: null,
  joinCodeInput: '',
  connectionStatus: 'idle', // 'idle' | 'creating' | 'waiting' | 'joining' | 'connected' | 'disconnected' | 'error'
  statusMessage: 'Create a room or enter a code to play online.',
  banner: null, // { type: 'error' | 'info', text: string }
  toast: null,
  copiedType: null, // 'code' | 'link' | null
};

let toastTimer = null;
let copyTimer = null;
let aiMoveTimer = null;
let pollTimer = null;
let pollInFlight = false;
let broadcastChannel = null;
let actionBusy = false;

function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ROOM_CHARSET[Math.floor(Math.random() * ROOM_CHARSET.length)];
  }
  return code;
}

function getStartingSymbol(roundNumber) {
  return roundNumber % 2 === 1 ? 'X' : 'O';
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

function showToast(text) {
  state.toast = text;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    render();
  }, 2400);
  render();
}

function setBanner(type, text) {
  state.banner = text ? { type, text } : null;
}

function resetScores() {
  state.scores = { X: 0, O: 0, draws: 0 };
  state.round = 1;
}

function resetBoard(nextRound = false) {
  if (aiMoveTimer) {
    clearTimeout(aiMoveTimer);
    aiMoveTimer = null;
  }
  if (nextRound) {
    state.round += 1;
  }
  state.board = Array(9).fill(null);
  state.currentTurn = getStartingSymbol(state.round);
  state.winner = null;
  state.winningLine = [];
}

function stopSync() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  pollInFlight = false;
  if (broadcastChannel) {
    try {
      broadcastChannel.close();
    } catch {
      // ignore close errors
    }
    broadcastChannel = null;
  }
}

function teardownRoom() {
  stopSync();
  state.roomCode = '';
  state.roomVersion = 0;
  state.serverRoom = null;
  state.lastSeenReactionId = null;
  state.mySymbol = null;
  state.connectionStatus = 'idle';
  state.statusMessage = 'Create a room or enter a code to play online.';
  state.opponentName = 'Opponent';
}

function broadcastMessage(payload) {
  if (broadcastChannel) {
    try {
      broadcastChannel.postMessage(payload);
    } catch {
      // ignore channel errors
    }
  }
}

async function apiCall(body) {
  const res = await fetch('/api/room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = { ok: false, message: `Server returned status ${res.status}` };
  }
  return { status: res.status, data };
}

function applyServerRoom(room, options = {}) {
  if (!room || !room.code || room.code !== state.roomCode) return false;
  if (!options.force && typeof room.version === 'number' && room.version < state.roomVersion) {
    return false;
  }

  const prevStatus = state.connectionStatus;
  const prevVersion = state.roomVersion;
  const nextStatus = room.hostId && room.guestId ? 'connected' : 'waiting';

  state.serverRoom = room;
  state.roomVersion = room.version;
  state.board = room.board.slice();
  state.round = room.round;
  state.currentTurn = room.currentTurn;
  state.winner = room.winner;
  state.winningLine = Array.isArray(room.winningLine) ? room.winningLine.slice() : [];
  state.scores = { ...room.scores };

  if (state.mySymbol === 'X') {
    state.opponentName = room.guestName || 'Opponent';
  } else if (state.mySymbol === 'O') {
    state.opponentName = room.hostName || 'Host';
  }

  state.connectionStatus = nextStatus;
  if (nextStatus === 'connected') {
    if (prevStatus !== 'connected') {
      state.statusMessage =
        state.mySymbol === 'X' ? 'Opponent joined! Match started.' : 'Connected to room! Match started.';
      setBanner(null, null);
    } else {
      state.statusMessage =
        state.mySymbol === 'X' ? 'Opponent joined! Match started.' : 'Connected to room! Match started.';
    }
  } else {
    state.statusMessage = 'Waiting for opponent to join...';
  }

  let toastShown = false;
  if (room.lastReaction && room.lastReaction.id !== state.lastSeenReactionId) {
    state.lastSeenReactionId = room.lastReaction.id;
    if (room.lastReaction.senderSymbol !== state.mySymbol && room.lastReaction.text) {
      showToast(`${room.lastReaction.senderName}: ${room.lastReaction.text}`);
      toastShown = true;
    }
  }

  if (options.broadcast) {
    broadcastMessage({ type: 'ROOM_SYNC', room });
  }

  const changed = prevStatus !== nextStatus || prevVersion !== room.version || Boolean(options.force);
  if (changed && !toastShown) {
    render();
  }
  return changed;
}

function openRoomChannel(code) {
  if (broadcastChannel) {
    try {
      broadcastChannel.close();
    } catch {
      // ignore
    }
    broadcastChannel = null;
  }
  if (typeof BroadcastChannel === 'undefined') return;

  const channel = new BroadcastChannel(`ttt-room-${code}`);
  broadcastChannel = channel;

  channel.onmessage = (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ROOM_SYNC' && msg.room && msg.room.code === state.roomCode) {
      applyServerRoom(msg.room);
      return;
    }

    // Instant multi-tab join handshake inside the same browser
    if (
      msg.type === 'JOIN_DIRECT' &&
      state.mySymbol === 'X' &&
      state.serverRoom &&
      msg.guestId &&
      msg.guestId !== PLAYER_ID
    ) {
      if (!state.serverRoom.guestId || state.serverRoom.guestId === msg.guestId) {
        const updatedRoom = {
          ...state.serverRoom,
          guestId: String(msg.guestId).slice(0, 64),
          guestName: String(msg.guestName || 'Guest').trim().slice(0, 20) || 'Guest',
          version: state.serverRoom.version + 1,
          lastUpdated: Date.now(),
        };
        applyServerRoom(updatedRoom, { broadcast: true, force: true });
        // Push updated room back to the serverless API so cross-device state also stays in sync
        apiCall({
          action: 'sync',
          code: state.roomCode,
          playerId: PLAYER_ID,
          playerName: state.playerName,
          clientRoom: updatedRoom,
        }).catch(() => {});
      }
    }
  };
}

function scheduleNextPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  if (state.mode !== 'online' || !state.roomCode) return;
  const jitter = Math.floor(Math.random() * 120);
  pollTimer = setTimeout(pollRoom, POLL_INTERVAL_MS + jitter);
}

async function pollRoom() {
  if (state.mode !== 'online' || !state.roomCode) return;
  if (pollInFlight) {
    scheduleNextPoll();
    return;
  }

  pollInFlight = true;
  const activeCode = state.roomCode;
  try {
    const { data } = await apiCall({
      action: 'sync',
      code: activeCode,
      playerId: PLAYER_ID,
      playerName: state.playerName,
      clientRoom: state.serverRoom,
    });
    if (state.roomCode !== activeCode) return;
    if (data && data.ok && data.room) {
      const updated = applyServerRoom(data.room);
      if (updated) {
        broadcastMessage({ type: 'ROOM_SYNC', room: data.room });
      }
    }
  } catch {
    // Transient network hiccup; keep polling quietly
  } finally {
    pollInFlight = false;
    if (state.mode === 'online' && state.roomCode === activeCode) {
      scheduleNextPoll();
    }
  }
}

async function createRoom() {
  teardownRoom();
  setBanner(null, null);

  const code = generateRoomCode();
  state.roomCode = code;
  state.mySymbol = 'X';
  state.connectionStatus = 'creating';
  state.statusMessage = 'Creating room...';
  state.playerName = state.playerName === 'Player' ? 'Host' : state.playerName;
  render();

  try {
    const { data } = await apiCall({
      action: 'create',
      code,
      playerId: PLAYER_ID,
      playerName: state.playerName.trim() || 'Host',
    });

    if (!data || !data.ok || !data.room) {
      state.connectionStatus = 'error';
      state.statusMessage = 'Could not create room.';
      setBanner('error', data?.message || 'Failed to create room.');
      render();
      return;
    }

    state.roomCode = data.room.code;
    state.mySymbol = 'X';
    openRoomChannel(state.roomCode);
    applyServerRoom(data.room, { force: true, broadcast: true });
    scheduleNextPoll();
  } catch {
    state.connectionStatus = 'error';
    state.statusMessage = 'Could not create room.';
    setBanner('error', 'Network error while creating room. Please try again.');
    render();
  }
}

async function joinRoom(rawCode) {
  const code = String(rawCode || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);

  if (code.length < 4) {
    setBanner('error', 'Please enter a valid 6-character room code.');
    render();
    return;
  }

  teardownRoom();
  setBanner(null, null);

  state.roomCode = code;
  state.joinCodeInput = code;
  state.mySymbol = 'O';
  state.connectionStatus = 'joining';
  state.statusMessage = `Joining room ${code}...`;
  state.playerName = state.playerName === 'Player' ? 'Guest' : state.playerName;
  openRoomChannel(code);
  render();

  // Notify any host tab in the same browser immediately via BroadcastChannel
  broadcastMessage({
    type: 'JOIN_DIRECT',
    guestId: PLAYER_ID,
    guestName: state.playerName.trim() || 'Guest',
  });

  try {
    const { data } = await apiCall({
      action: 'join',
      code,
      playerId: PLAYER_ID,
      playerName: state.playerName.trim() || 'Guest',
    });

    // If BroadcastChannel already connected us to the room while API was responding, keep the newer room state
    if (state.connectionStatus === 'connected' && state.serverRoom) {
      scheduleNextPoll();
      return;
    }

    if (data && data.ok && data.room) {
      state.mySymbol = data.symbol || 'O';
      applyServerRoom(data.room, { force: true, broadcast: true });
      scheduleNextPoll();
      return;
    }

    // Give BroadcastChannel host a brief window to reply before showing Room Not Found
    await new Promise((resolve) => setTimeout(resolve, 450));
    if (state.connectionStatus === 'connected' && state.serverRoom) {
      scheduleNextPoll();
      return;
    }

    stopSync();
    state.connectionStatus = 'error';
    state.statusMessage = data?.error === 'ROOM_FULL' ? 'Room is full.' : 'Room not found.';
    setBanner('error', data?.message || 'Room not found or expired. Double-check the code.');
    render();
  } catch {
    if (state.connectionStatus === 'connected' && state.serverRoom) {
      scheduleNextPoll();
      return;
    }
    stopSync();
    state.connectionStatus = 'error';
    state.statusMessage = 'Could not join room.';
    setBanner('error', 'Network error while joining room. Please try again.');
    render();
  }
}

function applyLocalMove(index, symbol) {
  state.board[index] = symbol;
  const result = checkWinner(state.board);

  if (result.winner) {
    state.winner = result.winner;
    state.winningLine = result.line;
    if (result.winner === 'draw') {
      state.scores.draws += 1;
    } else {
      state.scores[result.winner] += 1;
    }
  } else {
    state.currentTurn = symbol === 'X' ? 'O' : 'X';
  }

  render();

  if (state.mode === 'ai' && !state.winner && state.currentTurn === 'O') {
    aiMoveTimer = setTimeout(() => {
      const move = findBestMove(state.board);
      if (move !== null) {
        applyLocalMove(move, 'O');
      }
    }, 320);
  }
}

async function submitOnlineMove(index) {
  if (actionBusy || !state.serverRoom) return;
  if (state.connectionStatus !== 'connected' || state.currentTurn !== state.mySymbol) return;
  if (state.board[index] !== null || state.winner) return;

  actionBusy = true;
  setBanner(null, null);

  // Build optimistic snapshot so both tabs update instantaneously
  const nextBoard = state.board.slice();
  nextBoard[index] = state.mySymbol;
  const result = checkWinner(nextBoard);
  const nextScores = { ...state.scores };
  if (result.winner === 'draw') nextScores.draws += 1;
  else if (result.winner) nextScores[result.winner] += 1;

  const optimisticRoom = {
    ...state.serverRoom,
    board: nextBoard,
    currentTurn: result.winner ? state.currentTurn : state.mySymbol === 'X' ? 'O' : 'X',
    winner: result.winner,
    winningLine: result.line,
    scores: nextScores,
    version: state.serverRoom.version + 1,
    lastUpdated: Date.now(),
  };

  applyServerRoom(optimisticRoom, { force: true, broadcast: true });

  try {
    const { data } = await apiCall({
      action: 'move',
      code: state.roomCode,
      playerId: PLAYER_ID,
      index,
      clientRoom: optimisticRoom,
    });
    if (data && data.ok && data.room) {
      applyServerRoom(data.room, { broadcast: true });
    }
  } catch {
    // BroadcastChannel already synced same-browser tabs; polling will re-sync
  } finally {
    actionBusy = false;
  }
}

function handleCellClick(index) {
  if (state.board[index] !== null || state.winner) return;

  if (state.mode === 'online') {
    submitOnlineMove(index);
    return;
  }

  if (state.mode === 'ai') {
    if (state.currentTurn !== 'X') return;
    applyLocalMove(index, 'X');
    return;
  }

  applyLocalMove(index, state.currentTurn);
}

async function handleRematch() {
  setBanner(null, null);
  if (state.mode === 'online') {
    if (state.connectionStatus !== 'connected' || !state.serverRoom) return;
    const nextRound = state.round + 1;
    const optimisticRoom = {
      ...state.serverRoom,
      round: nextRound,
      board: Array(9).fill(null),
      currentTurn: getStartingSymbol(nextRound),
      winner: null,
      winningLine: [],
      version: state.serverRoom.version + 1,
      lastUpdated: Date.now(),
    };
    applyServerRoom(optimisticRoom, { force: true, broadcast: true });

    try {
      const { data } = await apiCall({
        action: 'rematch',
        code: state.roomCode,
        playerId: PLAYER_ID,
        clientRoom: optimisticRoom,
      });
      if (data && data.ok && data.room) {
        applyServerRoom(data.room, { broadcast: true });
      }
    } catch {
      // keep optimistic state
    }
    return;
  }

  resetBoard(true);
  render();
  if (state.mode === 'ai' && state.currentTurn === 'O') {
    aiMoveTimer = setTimeout(() => {
      const move = findBestMove(state.board);
      if (move !== null) applyLocalMove(move, 'O');
    }, 320);
  }
}

async function handleReaction(text) {
  if (state.mode !== 'online' || state.connectionStatus !== 'connected' || !state.serverRoom) return;

  const reactionObj = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    senderSymbol: state.mySymbol,
    senderName: state.playerName.trim() || (state.mySymbol === 'X' ? 'Host' : 'Guest'),
    text,
  };
  const optimisticRoom = {
    ...state.serverRoom,
    lastReaction: reactionObj,
    version: state.serverRoom.version + 1,
    lastUpdated: Date.now(),
  };

  state.lastSeenReactionId = reactionObj.id;
  state.serverRoom = optimisticRoom;
  state.roomVersion = optimisticRoom.version;
  broadcastMessage({ type: 'ROOM_SYNC', room: optimisticRoom });
  showToast(`You: ${text}`);

  try {
    const { data } = await apiCall({
      action: 'reaction',
      code: state.roomCode,
      playerId: PLAYER_ID,
      text,
      clientRoom: optimisticRoom,
    });
    if (data && data.ok && data.room) {
      applyServerRoom(data.room, { broadcast: true });
    }
  } catch {
    // ignore transient errors
  }
}

function switchMode(newMode) {
  if (state.mode === newMode) return;
  if (newMode !== 'online') {
    teardownRoom();
  }
  state.mode = newMode;
  setBanner(null, null);
  resetScores();
  resetBoard(false);
  render();
}

// Minimax AI (unbeatable 'O')
function minimax(board, isMaximizing) {
  const res = checkWinner(board);
  if (res.winner === 'O') return 10;
  if (res.winner === 'X') return -10;
  if (res.winner === 'draw') return 0;

  if (isMaximizing) {
    let best = -Infinity;
    for (let i = 0; i < 9; i++) {
      if (board[i] === null) {
        board[i] = 'O';
        best = Math.max(best, minimax(board, false));
        board[i] = null;
      }
    }
    return best;
  }

  let best = Infinity;
  for (let i = 0; i < 9; i++) {
    if (board[i] === null) {
      board[i] = 'X';
      best = Math.min(best, minimax(board, true));
      board[i] = null;
    }
  }
  return best;
}

function findBestMove(board) {
  let bestScore = -Infinity;
  let bestMove = null;
  for (let i = 0; i < 9; i++) {
    if (board[i] === null) {
      board[i] = 'O';
      const score = minimax(board, false);
      board[i] = null;
      if (score > bestScore) {
        bestScore = score;
        bestMove = i;
      }
    }
  }
  return bestMove;
}

async function copyText(text, type) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const input = document.createElement('input');
    input.value = text;
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    document.body.removeChild(input);
  }
  state.copiedType = type;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    state.copiedType = null;
    render();
  }, 1800);
  render();
}

function getInviteUrl() {
  return `${window.location.origin}${window.location.pathname}?room=${state.roomCode}`;
}

function getTurnText() {
  if (state.winner === 'draw') return "It's a Draw!";
  if (state.winner) {
    if (state.mode === 'online') {
      return state.winner === state.mySymbol ? 'You Won!' : `${state.opponentName} Won!`;
    }
    if (state.mode === 'ai') {
      return state.winner === 'X' ? 'You Won!' : 'AI Won!';
    }
    return `Player ${state.winner} Wins!`;
  }
  if (state.mode === 'online') {
    if (state.connectionStatus !== 'connected') {
      return state.mySymbol ? `You are ${state.mySymbol}` : 'Not connected';
    }
    return state.currentTurn === state.mySymbol
      ? `Your Turn (${state.mySymbol})`
      : `${state.opponentName}'s Turn (${state.currentTurn})`;
  }
  if (state.mode === 'ai') {
    return state.currentTurn === 'X' ? 'Your Turn (X)' : 'AI Thinking (O)...';
  }
  return `Turn: ${state.currentTurn}`;
}

function getPlayerLabels() {
  if (state.mode === 'online') {
    if (state.mySymbol === 'X') {
      return { x: 'You (X)', o: `${state.opponentName} (O)` };
    }
    if (state.mySymbol === 'O') {
      return { x: `${state.opponentName} (X)`, o: 'You (O)' };
    }
    return { x: 'Player X', o: 'Player O' };
  }
  if (state.mode === 'ai') {
    return { x: 'You (X)', o: 'Smart AI (O)' };
  }
  return { x: 'Player X', o: 'Player O' };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function render() {
  const activeEl = document.activeElement;
  const activeId = activeEl && (activeEl.id === 'player-name-input' || activeEl.id === 'join-code-input') ? activeEl.id : null;
  const selStart = activeId ? activeEl.selectionStart : null;
  const selEnd = activeId ? activeEl.selectionEnd : null;

  const app = document.getElementById('app');
  const labels = getPlayerLabels();
  const isBoardInteractive =
    !state.winner &&
    (state.mode === 'local' ||
      (state.mode === 'ai' && state.currentTurn === 'X') ||
      (state.mode === 'online' &&
        state.connectionStatus === 'connected' &&
        state.currentTurn === state.mySymbol));

  const dotClass =
    state.mode !== 'online'
      ? 'online'
      : state.connectionStatus === 'connected'
        ? 'online'
        : state.connectionStatus === 'waiting' || state.connectionStatus === 'creating' || state.connectionStatus === 'joining'
          ? 'waiting'
          : state.connectionStatus === 'error' || state.connectionStatus === 'disconnected'
            ? 'error'
            : '';

  const turnClass = state.winner
    ? 'turn-win'
    : state.currentTurn === 'X'
      ? 'turn-x'
      : 'turn-o';

  const statusText =
    state.mode === 'online'
      ? state.statusMessage
      : state.mode === 'ai'
        ? 'Playing vs Minimax AI'
        : 'Pass & Play (Same Device)';

  app.innerHTML = `
    ${state.toast ? `<div class="reaction-toast">${escapeHtml(state.toast)}</div>` : ''}
    <main class="app-shell">
      <header class="header">
        <h1 class="title">
          <span class="mark-x">X</span>
          Tic-Tac-Toe
          <span class="mark-o">O</span>
        </h1>
        <p class="subtitle">Real-time Online Multiplayer · Cloud Room Sync</p>
      </header>

      <nav class="mode-tabs" aria-label="Game modes">
        <button class="mode-tab ${state.mode === 'online' ? 'active' : ''}" data-mode="online">Online Rooms</button>
        <button class="mode-tab ${state.mode === 'local' ? 'active' : ''}" data-mode="local">Local 2P</button>
        <button class="mode-tab ${state.mode === 'ai' ? 'active' : ''}" data-mode="ai">vs Smart AI</button>
      </nav>

      ${
        state.mode === 'online'
          ? `
        <section class="online-panel" aria-label="Online room controls">
          <div class="panel-row">
            <input
              id="player-name-input"
              class="text-input"
              type="text"
              maxlength="20"
              placeholder="Your nickname"
              value="${escapeHtml(state.playerName)}"
            />
            <button id="create-room-btn" class="btn btn-primary">
              ${state.roomCode && state.mySymbol === 'X' ? 'New Room' : 'Create Room'}
            </button>
          </div>
          <div class="panel-row">
            <input
              id="join-code-input"
              class="text-input code-input"
              type="text"
              maxlength="6"
              placeholder="ROOM CODE"
              value="${escapeHtml(state.joinCodeInput)}"
            />
            <button id="join-room-btn" class="btn btn-accent">Join Room</button>
          </div>
          ${
            state.roomCode
              ? `
            <div class="room-card">
              <div class="room-code-row">
                <div>
                  <div class="room-label">Room Code · You are ${state.mySymbol || '-'}</div>
                  <div id="room-code-display" class="room-code">${escapeHtml(state.roomCode)}</div>
                </div>
                <div class="room-actions">
                  <button id="copy-code-btn" class="btn btn-secondary btn-sm">
                    ${state.copiedType === 'code' ? 'Copied!' : 'Copy Code'}
                  </button>
                  <button id="copy-link-btn" class="btn btn-secondary btn-sm">
                    ${state.copiedType === 'link' ? 'Link Copied!' : 'Copy Invite Link'}
                  </button>
                  <button id="open-tab-btn" class="btn btn-secondary btn-sm">
                    Open 2nd Tab
                  </button>
                </div>
              </div>
            </div>
          `
              : ''
          }
        </section>
      `
          : ''
      }

      ${
        state.banner
          ? `<div class="banner-message ${state.banner.type === 'error' ? 'banner-error' : 'banner-info'}">${escapeHtml(state.banner.text)}</div>`
          : ''
      }

      <div class="status-bar">
        <div class="status-pill">
          <span class="status-dot ${dotClass}"></span>
          <span id="status-text">${escapeHtml(statusText)}</span>
        </div>
        <div id="turn-badge" class="turn-badge ${turnClass}">${escapeHtml(getTurnText())}</div>
      </div>

      <section class="scoreboard" aria-label="Scoreboard">
        <div class="score-card score-x ${!state.winner && state.currentTurn === 'X' ? 'active-player-x' : ''}">
          <div class="score-label">${escapeHtml(labels.x)}</div>
          <div class="score-value">${state.scores.X}</div>
        </div>
        <div class="score-card">
          <div class="score-label">Draws</div>
          <div class="score-value">${state.scores.draws}</div>
        </div>
        <div class="score-card score-o ${!state.winner && state.currentTurn === 'O' ? 'active-player-o' : ''}">
          <div class="score-label">${escapeHtml(labels.o)}</div>
          <div class="score-value">${state.scores.O}</div>
        </div>
      </section>

      <section class="board" aria-label="Tic-Tac-Toe Board">
        ${state.board
          .map((value, idx) => {
            const isWinning = state.winningLine.includes(idx);
            const classes = [
              'cell',
              value ? 'filled' : '',
              value === 'X' ? 'mark-x' : '',
              value === 'O' ? 'mark-o' : '',
              isWinning ? 'winning' : '',
            ]
              .filter(Boolean)
              .join(' ');
            const disabled = Boolean(value) || !isBoardInteractive;
            return `<button
              type="button"
              class="${classes}"
              data-cell="${idx}"
              aria-label="Cell ${idx + 1}${value ? ` ${value}` : ''}"
              ${disabled ? 'disabled' : ''}
            >${value || ''}</button>`;
          })
          .join('')}
      </section>

      ${
        state.mode === 'online'
          ? `
        <div class="reactions" aria-label="Quick reactions">
          ${REACTIONS.map(
            (r) =>
              `<button class="reaction-btn" data-reaction="${escapeHtml(r)}" ${state.connectionStatus !== 'connected' ? 'disabled' : ''}>${escapeHtml(r)}</button>`
          ).join('')}
        </div>
      `
          : ''
      }

      <div class="footer-actions">
        <button id="rematch-btn" class="btn btn-primary" ${state.mode === 'online' && state.connectionStatus !== 'connected' ? 'disabled' : ''}>
          ${state.winner ? 'Play Rematch' : 'Next Round'}
        </button>
        <button id="reset-score-btn" class="btn btn-secondary">Reset Scores</button>
      </div>

      <p class="helper-text">Round ${state.round} · ${getStartingSymbol(state.round)} starts first this round</p>
    </main>
  `;

  bindEvents();

  if (activeId) {
    const nextEl = document.getElementById(activeId);
    if (nextEl) {
      nextEl.focus();
      if (selStart !== null && selEnd !== null && typeof nextEl.setSelectionRange === 'function') {
        nextEl.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

function bindEvents() {
  document.querySelectorAll('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  document.querySelectorAll('[data-cell]').forEach((cell) => {
    cell.addEventListener('click', () => handleCellClick(Number(cell.dataset.cell)));
  });

  const nameInput = document.getElementById('player-name-input');
  if (nameInput) {
    nameInput.addEventListener('input', (e) => {
      state.playerName = e.target.value;
    });
  }

  const joinInput = document.getElementById('join-code-input');
  if (joinInput) {
    joinInput.addEventListener('input', (e) => {
      state.joinCodeInput = e.target.value.toUpperCase();
    });
    joinInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') joinRoom(state.joinCodeInput);
    });
  }

  const createBtn = document.getElementById('create-room-btn');
  if (createBtn) {
    createBtn.addEventListener('click', () => createRoom());
  }

  const joinBtn = document.getElementById('join-room-btn');
  if (joinBtn) {
    joinBtn.addEventListener('click', () => joinRoom(state.joinCodeInput));
  }

  const copyCodeBtn = document.getElementById('copy-code-btn');
  if (copyCodeBtn) {
    copyCodeBtn.addEventListener('click', () => copyText(state.roomCode, 'code'));
  }

  const copyLinkBtn = document.getElementById('copy-link-btn');
  if (copyLinkBtn) {
    copyLinkBtn.addEventListener('click', () => copyText(getInviteUrl(), 'link'));
  }

  const openTabBtn = document.getElementById('open-tab-btn');
  if (openTabBtn) {
    openTabBtn.addEventListener('click', () => {
      window.open(getInviteUrl(), '_blank', 'noopener');
    });
  }

  document.querySelectorAll('[data-reaction]').forEach((btn) => {
    btn.addEventListener('click', () => handleReaction(btn.dataset.reaction));
  });

  const rematchBtn = document.getElementById('rematch-btn');
  if (rematchBtn) {
    rematchBtn.addEventListener('click', handleRematch);
  }

  const resetScoreBtn = document.getElementById('reset-score-btn');
  if (resetScoreBtn) {
    resetScoreBtn.addEventListener('click', () => {
      resetScores();
      resetBoard(false);
      render();
    });
  }
}

// Auto-join if ?room=CODE is present in URL
render();
const params = new URLSearchParams(window.location.search);
const roomFromUrl = params.get('room');
if (roomFromUrl) {
  state.mode = 'online';
  state.joinCodeInput = roomFromUrl.toUpperCase();
  joinRoom(roomFromUrl);
}
