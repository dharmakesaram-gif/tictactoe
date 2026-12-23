import './style.css';
import { Peer } from 'peerjs';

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
const PEER_PREFIX = 'ttt-mp-';
const REACTIONS = ['🔥', '👏', 'GG!', 'Nice move!', 'Rematch?'];

const state = {
  mode: 'online', // 'online' | 'local' | 'ai'
  board: Array(9).fill(null),
  round: 1,
  currentTurn: 'X',
  winner: null, // 'X' | 'O' | 'draw' | null
  winningLine: [],
  scores: { X: 0, O: 0, draws: 0 },

  // Online P2P state
  playerName: 'Player',
  opponentName: 'Opponent',
  mySymbol: null, // 'X' (host) | 'O' (guest)
  roomCode: '',
  joinCodeInput: '',
  peer: null,
  conn: null,
  connectionStatus: 'idle', // 'idle' | 'creating' | 'waiting' | 'joining' | 'connected' | 'disconnected' | 'error'
  statusMessage: 'Create a room or enter a code to play online.',
  banner: null, // { type: 'error' | 'info', text: string }
  toast: null,
  copiedType: null, // 'code' | 'link' | null
};

let toastTimer = null;
let copyTimer = null;
let aiMoveTimer = null;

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

function teardownPeer() {
  if (state.conn) {
    try {
      state.conn.close();
    } catch {
      // ignore close errors
    }
    state.conn = null;
  }
  if (state.peer) {
    try {
      state.peer.destroy();
    } catch {
      // ignore destroy errors
    }
    state.peer = null;
  }
  state.roomCode = '';
  state.mySymbol = null;
  state.connectionStatus = 'idle';
  state.statusMessage = 'Create a room or enter a code to play online.';
  state.opponentName = 'Opponent';
}

function sendMessage(payload) {
  if (state.conn && state.conn.open) {
    state.conn.send(payload);
  }
}

function attachConnectionHandlers(conn, isHost) {
  state.conn = conn;

  conn.on('open', () => {
    state.connectionStatus = 'connected';
    state.statusMessage = isHost ? 'Opponent joined! Match started.' : 'Connected to room! Match started.';
    setBanner(null, null);
    resetScores();
    resetBoard(false);
    sendMessage({ type: 'HELLO', name: state.playerName.trim() || (isHost ? 'Host (X)' : 'Guest (O)') });
    render();
  });

  conn.on('data', (raw) => {
    if (!raw || typeof raw !== 'object') return;
    switch (raw.type) {
      case 'HELLO': {
        state.opponentName = String(raw.name || 'Opponent').slice(0, 20);
        showToast(`${state.opponentName} connected!`);
        render();
        break;
      }
      case 'MOVE': {
        const idx = Number(raw.index);
        const sym = raw.symbol;
        if (
          Number.isInteger(idx) &&
          idx >= 0 &&
          idx < 9 &&
          (sym === 'X' || sym === 'O') &&
          state.board[idx] === null &&
          !state.winner &&
          state.currentTurn === sym
        ) {
          applyMove(idx, sym, false);
        }
        break;
      }
      case 'REMATCH': {
        resetBoard(true);
        setBanner('info', `${state.opponentName} started a rematch — ${state.currentTurn} goes first.`);
        render();
        break;
      }
      case 'REACTION': {
        const text = String(raw.text || '').slice(0, 24);
        if (text) {
          showToast(`${state.opponentName}: ${text}`);
        }
        break;
      }
      default:
        break;
    }
  });

  conn.on('close', () => {
    state.conn = null;
    if (state.mode === 'online') {
      state.connectionStatus = 'disconnected';
      state.statusMessage = 'Opponent disconnected.';
      setBanner('error', 'Your opponent left the room.');
      render();
    }
  });

  conn.on('error', () => {
    state.connectionStatus = 'error';
    state.statusMessage = 'Connection error occurred.';
    setBanner('error', 'Peer connection error. Please try reconnecting.');
    render();
  });
}

function createRoom(retryCount = 0) {
  teardownPeer();
  setBanner(null, null);

  const code = generateRoomCode();
  state.roomCode = code;
  state.mySymbol = 'X';
  state.connectionStatus = 'creating';
  state.statusMessage = 'Creating room...';
  state.playerName = state.playerName === 'Player' ? 'Host' : state.playerName;
  render();

  const peer = new Peer(`${PEER_PREFIX}${code}`);
  state.peer = peer;

  peer.on('open', () => {
    state.connectionStatus = 'waiting';
    state.statusMessage = 'Waiting for opponent to join...';
    render();
  });

  peer.on('connection', (incomingConn) => {
    if (state.conn && state.conn.open) {
      incomingConn.close();
      return;
    }
    attachConnectionHandlers(incomingConn, true);
  });

  peer.on('error', (err) => {
    if (err.type === 'unavailable-id' && retryCount < 4) {
      createRoom(retryCount + 1);
      return;
    }
    state.connectionStatus = 'error';
    state.statusMessage = 'Could not create room.';
    setBanner('error', err.message || `Peer error: ${err.type}`);
    render();
  });
}

function joinRoom(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length < 4) {
    setBanner('error', 'Please enter a valid 6-character room code.');
    render();
    return;
  }

  teardownPeer();
  setBanner(null, null);

  state.roomCode = code;
  state.joinCodeInput = code;
  state.mySymbol = 'O';
  state.connectionStatus = 'joining';
  state.statusMessage = `Joining room ${code}...`;
  state.playerName = state.playerName === 'Player' ? 'Guest' : state.playerName;
  render();

  const peer = new Peer();
  state.peer = peer;

  peer.on('open', () => {
    const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
    attachConnectionHandlers(conn, false);
  });

  peer.on('error', (err) => {
    state.connectionStatus = 'error';
    if (err.type === 'peer-unavailable') {
      state.statusMessage = 'Room not found.';
      setBanner('error', 'Room not found or host is offline. Double-check the code.');
    } else {
      state.statusMessage = 'Could not join room.';
      setBanner('error', err.message || `Connection failed: ${err.type}`);
    }
    render();
  });
}

function applyMove(index, symbol, broadcast = true) {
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

  if (broadcast && state.mode === 'online') {
    sendMessage({ type: 'MOVE', index, symbol });
  }

  render();

  if (state.mode === 'ai' && !state.winner && state.currentTurn === 'O') {
    aiMoveTimer = setTimeout(() => {
      const move = findBestMove(state.board);
      if (move !== null) {
        applyMove(move, 'O', false);
      }
    }, 320);
  }
}

function handleCellClick(index) {
  if (state.board[index] !== null || state.winner) return;

  if (state.mode === 'online') {
    if (state.connectionStatus !== 'connected' || !state.conn || !state.conn.open) return;
    if (state.currentTurn !== state.mySymbol) return;
    setBanner(null, null);
    applyMove(index, state.mySymbol, true);
    return;
  }

  if (state.mode === 'ai') {
    if (state.currentTurn !== 'X') return;
    applyMove(index, 'X', false);
    return;
  }

  applyMove(index, state.currentTurn, false);
}

function handleRematch() {
  setBanner(null, null);
  if (state.mode === 'online') {
    if (state.conn && state.conn.open) {
      resetBoard(true);
      sendMessage({ type: 'REMATCH' });
      render();
    }
    return;
  }
  resetBoard(true);
  render();
  if (state.mode === 'ai' && state.currentTurn === 'O') {
    aiMoveTimer = setTimeout(() => {
      const move = findBestMove(state.board);
      if (move !== null) applyMove(move, 'O', false);
    }, 320);
  }
}

function handleReaction(text) {
  if (state.mode !== 'online' || state.connectionStatus !== 'connected') return;
  sendMessage({ type: 'REACTION', text });
  showToast(`You: ${text}`);
}

function switchMode(newMode) {
  if (state.mode === newMode) return;
  if (newMode !== 'online') {
    teardownPeer();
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
    return state.currentTurn === state.mySymbol ? `Your Turn (${state.mySymbol})` : `${state.opponentName}'s Turn (${state.currentTurn})`;
  }
  if (state.mode === 'ai') {
    return state.currentTurn === 'X' ? 'Your Turn (X)' : 'AI Thinking (O)...';
  }
  return `Turn: ${state.currentTurn}`;
}

function getPlayerLabels() {
  if (state.mode === 'online') {
    if (state.mySymbol === 'X') {
      return { x: `You (X)`, o: `${state.opponentName} (O)` };
    }
    if (state.mySymbol === 'O') {
      return { x: `${state.opponentName} (X)`, o: `You (O)` };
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
        <p class="subtitle">Real-time WebRTC Multiplayer · Zero Backend Needed</p>
      </header>

      <nav class="mode-tabs" aria-label="Game modes">
        <button class="mode-tab ${state.mode === 'online' ? 'active' : ''}" data-mode="online">Online P2P</button>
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
