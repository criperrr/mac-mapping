/**
 * MacLab Control - Frontend Application Logic
 */

// Global State
const state = {
  activeTab: 'room4',
  systemInfo: null,
  roomsData: null,
  devices: [],
  routines: [],
  historyLogs: [],
  selectedDevice: null,
  currentCategoryFilter: 'ALL',
  batchTarget: 'room4',
  terminal: {
    xterm: null,
    fitAddon: null,
    ws: null,
    currentSession: null, // { mode: 'local' | 'ssh', deviceId, host, username }
    isFullscreen: false
  },
  dedicatedTerminal: {
    xterm: null,
    fitAddon: null,
    ws: null,
    isConnected: false,
    fontSize: 13
  },
  eventsWs: null,
  isScanning: false
};

// Initialize Application on DOM ready
document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  
  initEventsWebSocket();
  initXterm();

  await Promise.all([
    fetchSystemInfo(),
    fetchRooms(),
    fetchRoutines()
  ]);

  // Periodic refresh
  setInterval(() => {
    if (!state.isScanning) {
      fetchRooms(false);
    }
  }, 15000);
});

/* ==========================================================================
   NAVIGATION & TABS
   ========================================================================== */
function switchTab(tabId) {
  state.activeTab = tabId;

  // Update nav buttons
  document.querySelectorAll('.nav-tab').forEach(btn => {
    btn.classList.remove('active', 'text-white');
    btn.classList.add('text-slate-400');
  });
  const activeBtn = document.getElementById(`tab-btn-${tabId}`);
  if (activeBtn) {
    activeBtn.classList.add('active', 'text-white');
    activeBtn.classList.remove('text-slate-400');
  }

  // Update views
  document.querySelectorAll('.tab-view').forEach(view => view.classList.add('hidden'));
  const activeView = document.getElementById(`view-${tabId}`);
  if (activeView) {
    activeView.classList.remove('hidden');
  }

  if (tabId === 'history') {
    loadHistory();
  } else if (tabId === 'routines') {
    renderRoutinesGrid();
  } else if (tabId === 'all-rooms') {
    renderOverviewRooms();
  } else if (tabId === 'terminal') {
    initDedicatedTerminal();
    setTimeout(() => {
      if (state.dedicatedTerminal.fitAddon) {
        state.dedicatedTerminal.fitAddon.fit();
      }
      if (state.dedicatedTerminal.xterm) {
        state.dedicatedTerminal.xterm.focus();
      }
    }, 100);
  }

  lucide.createIcons();
}

/* ==========================================================================
   API FETCHING & STATE SYNC
   ========================================================================== */
async function fetchSystemInfo() {
  try {
    const res = await fetch('/api/system');
    state.systemInfo = await res.json();

    document.getElementById('current-hostname').textContent = state.systemInfo.hostname || 'mac403.local';
    document.getElementById('current-ip').textContent = `IP: ${state.systemInfo.network?.localIp || '10.153.0.143'}`;
    document.getElementById('current-user-badge').textContent = state.systemInfo.runningAsRoot ? 'root (sudo)' : state.systemInfo.userInfo?.username;
  } catch (err) {
    console.error('[-] Erro ao carregar informações do sistema:', err);
  }
}

async function fetchRooms(showLoading = true) {
  try {
    const res = await fetch('/api/rooms');
    state.roomsData = await res.json();
    
    renderRoom4();
    renderRoom3();
    if (state.activeTab === 'all-rooms') {
      renderOverviewRooms();
    }
  } catch (err) {
    console.error('[-] Erro ao carregar layout das salas:', err);
  }
}

async function fetchRoutines() {
  try {
    const res = await fetch('/api/routines');
    state.routines = await res.json();
    populateRoutineDropdowns();
    renderRoutinesGrid();
  } catch (err) {
    console.error('[-] Erro ao carregar rotinas:', err);
  }
}

async function loadHistory() {
  const container = document.getElementById('history-logs-container');
  try {
    const res = await fetch('/api/history?limit=50');
    state.historyLogs = await res.json();

    if (state.historyLogs.length === 0) {
      container.innerHTML = `<div class="text-center py-12 text-slate-500 text-sm">Nenhum log de execução registrado ainda.</div>`;
      return;
    }

    container.innerHTML = state.historyLogs.map(log => {
      const isSuccess = log.status === 'success';
      const isRunning = log.status === 'running';
      const statusClass = isSuccess ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20' : (isRunning ? 'text-amber-400 bg-amber-500/10 border-amber-500/20' : 'text-rose-400 bg-rose-500/10 border-rose-500/20');
      const statusIcon = isSuccess ? 'check-circle-2' : (isRunning ? 'loader-2 animate-spin' : 'alert-triangle');

      return `
        <div class="p-4 hover:bg-slate-850/50 transition-all">
          <div class="flex items-center justify-between gap-4 flex-wrap mb-2">
            <div class="flex items-center gap-3">
              <span class="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold border ${statusClass} flex items-center gap-1.5">
                <i data-lucide="${statusIcon}" class="w-3.5 h-3.5"></i>
                ${log.status.toUpperCase()}
              </span>
              <strong class="text-sm text-slate-200 font-mono">${log.target_name || log.target_device_id || 'Mac'}</strong>
              <span class="text-xs text-slate-400 font-mono">(${log.ip || 'Local'})</span>
              <span class="text-xs text-slate-400">•</span>
              <span class="text-xs font-semibold text-indigo-300">${escapeHtml(log.routine_name)}</span>
            </div>
            <div class="flex items-center gap-3 text-xs text-slate-400 font-mono">
              <span>${log.duration_ms ? `${log.duration_ms}ms` : ''}</span>
              <span>•</span>
              <span>${new Date(log.started_at).toLocaleString('pt-BR')}</span>
            </div>
          </div>

          ${(log.stdout || log.stderr) ? `
            <div class="mt-2 bg-black/70 rounded-xl p-3 border border-slate-800/80 font-mono text-xs max-h-36 overflow-y-auto whitespace-pre-wrap select-text">
              ${log.stdout ? `<div class="text-emerald-400">${escapeHtml(log.stdout)}</div>` : ''}
              ${log.stderr ? `<div class="text-rose-400 mt-1">${escapeHtml(log.stderr)}</div>` : ''}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    lucide.createIcons();
  } catch (err) {
    container.innerHTML = `<div class="text-center py-12 text-rose-400 text-sm">Erro ao carregar histórico: ${err.message}</div>`;
  }
}

async function clearHistory() {
  if (!confirm('Deseja realmente limpar todo o histórico de execuções?')) return;
  try {
    await fetch('/api/history', { method: 'DELETE' });
    showToast('Histórico limpo com sucesso!', 'success');
    loadHistory();
  } catch (err) {
    showToast(`Erro ao limpar histórico: ${err.message}`, 'error');
  }
}

/* ==========================================================================
   CLASSROOM RENDERING (SALA 4 & SALA 3)
   ========================================================================== */

function renderRoom4() {
  const container = document.getElementById('room4-grid');
  const room = state.roomsData?.room4;
  if (!container || !room) return;

  let onlineCount = 0;
  let totalCount = 0;

  const rowsHtml = room.rows.map(row => {
    // Left group: 3 Macs (e.g. 401, 402, 403)
    const leftHtml = row.leftGroup.map(mac => {
      totalCount++;
      if (mac.status === 'online') onlineCount++;
      return renderMacCard(mac);
    }).join('');

    // Right group: 1 Mac (e.g. 404)
    const rightHtml = row.rightGroup.map(mac => {
      totalCount++;
      if (mac.status === 'online') onlineCount++;
      return renderMacCard(mac);
    }).join('');

    return `
      <div class="flex items-center gap-3 w-full">
        <!-- Row Label -->
        <div class="w-16 flex-shrink-0 text-center">
          <span class="px-2 py-1 rounded bg-slate-800 text-slate-400 text-[10px] font-mono font-bold block">
            Fila ${row.rowNumber}
          </span>
        </div>

        <!-- Left Group (3 Macs) -->
        <div class="grid grid-cols-3 gap-3 flex-1 desk-group">
          ${leftHtml}
        </div>

        <!-- Central Aisle -->
        <div class="aisle-divider px-2 py-6 text-slate-500 font-mono text-[10px] select-none text-center">
          <i data-lucide="footprints" class="w-3.5 h-3.5 mb-1 mx-auto opacity-50"></i>
          <span>corredor</span>
        </div>

        <!-- Right Group (1 Mac) -->
        <div class="w-1/4 max-w-[280px] desk-group">
          ${rightHtml}
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = rowsHtml;
  document.getElementById('room4-online-count').textContent = onlineCount;
  lucide.createIcons();
}

function renderRoom3() {
  const container = document.getElementById('room3-grid');
  const room = state.roomsData?.room3;
  if (!container || !room) return;

  let onlineCount = 0;
  let totalCount = 0;

  const rowsHtml = room.rows.map(row => {
    // Left group: 1 Mac (e.g. 301)
    const leftHtml = row.leftGroup.map(mac => {
      totalCount++;
      if (mac.status === 'online') onlineCount++;
      return renderMacCard(mac);
    }).join('');

    // Right group: 3 Macs (e.g. 302, 303, 304)
    const rightHtml = row.rightGroup.map(mac => {
      totalCount++;
      if (mac.status === 'online') onlineCount++;
      return renderMacCard(mac);
    }).join('');

    return `
      <div class="flex items-center gap-3 w-full">
        <!-- Row Label -->
        <div class="w-16 flex-shrink-0 text-center">
          <span class="px-2 py-1 rounded bg-slate-800 text-slate-400 text-[10px] font-mono font-bold block">
            Fila ${row.rowNumber}
          </span>
        </div>

        <!-- Left Group (1 Mac - Mirrored!) -->
        <div class="w-1/4 max-w-[280px] desk-group">
          ${leftHtml}
        </div>

        <!-- Central Aisle -->
        <div class="aisle-divider px-2 py-6 text-slate-500 font-mono text-[10px] select-none text-center">
          <i data-lucide="footprints" class="w-3.5 h-3.5 mb-1 mx-auto opacity-50"></i>
          <span>corredor</span>
        </div>

        <!-- Right Group (3 Macs - Mirrored!) -->
        <div class="grid grid-cols-3 gap-3 flex-1 desk-group">
          ${rightHtml}
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = rowsHtml;
  document.getElementById('room3-online-count').textContent = onlineCount;
  lucide.createIcons();
}

function renderOverviewRooms() {
  const room4Container = document.getElementById('overview-room4-grid');
  const room3Container = document.getElementById('overview-room3-grid');
  if (!room4Container || !room3Container) return;

  if (state.roomsData?.room4) {
    room4Container.innerHTML = state.roomsData.room4.rows.map(row => {
      const left = row.leftGroup.map(mac => renderMiniMacCard(mac)).join('');
      const right = row.rightGroup.map(mac => renderMiniMacCard(mac)).join('');
      return `<div class="flex gap-2 items-center"><div class="grid grid-cols-3 gap-1.5 flex-1">${left}</div><div class="w-4 text-center text-slate-600 text-[9px]">|</div><div class="w-1/4">${right}</div></div>`;
    }).join('');
  }

  if (state.roomsData?.room3) {
    room3Container.innerHTML = state.roomsData.room3.rows.map(row => {
      const left = row.leftGroup.map(mac => renderMiniMacCard(mac)).join('');
      const right = row.rightGroup.map(mac => renderMiniMacCard(mac)).join('');
      return `<div class="flex gap-2 items-center"><div class="w-1/4">${left}</div><div class="w-4 text-center text-slate-600 text-[9px]">|</div><div class="grid grid-cols-3 gap-1.5 flex-1">${right}</div></div>`;
    }).join('');
  }

  lucide.createIcons();
}

function renderMacCard(mac) {
  const isOnline = mac.status === 'online';
  const isLocal = !!mac.is_local || mac.id === 'mac403';
  const hasSsh = !!mac.ssh_open;

  const cardStatusClass = isLocal ? 'is-current-mac' : (isOnline ? 'status-online' : 'status-offline');
  const glowColor = isLocal ? 'from-purple-500/20 to-indigo-500/20' : (isOnline ? 'from-emerald-500/20 to-teal-500/20' : 'from-slate-800/40 to-slate-900/40');

  return `
    <div class="mac-card ${cardStatusClass} border rounded-xl p-3 flex flex-col justify-between select-none cursor-pointer group"
         onclick="openMacModal('${mac.id}')">
      
      <!-- Top Card Row -->
      <div class="flex items-center justify-between gap-1 mb-2">
        <div class="flex items-center gap-1.5">
          <div class="w-2 h-2 rounded-full ${isOnline ? 'bg-emerald-400 shadow-sm shadow-emerald-400' : 'bg-slate-600'}"></div>
          <strong class="font-extrabold text-sm tracking-tight text-white font-mono">${mac.mac_id || `MAC${mac.number}`}</strong>
        </div>

        ${isLocal ? `
          <span class="px-1.5 py-0.5 rounded bg-purple-500/30 border border-purple-400/40 text-purple-200 text-[9px] font-bold font-mono">
            ESTE MAC
          </span>
        ` : (hasSsh ? `
          <span class="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/30 text-cyan-300 text-[9px] font-semibold font-mono">
            SSH
          </span>
        ` : `
          <span class="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[9px] font-mono">
            ${isOnline ? 'Ativo' : 'Off'}
          </span>
        `)}
      </div>

      <!-- Center Card Visual Mockup -->
      <div class="relative py-2 flex items-center justify-center">
        <div class="w-14 h-9 rounded-md bg-gradient-to-tr ${glowColor} border border-slate-700/80 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform">
          <i data-lucide="apple" class="w-4 h-4 ${isOnline ? 'text-slate-200' : 'text-slate-600'}"></i>
        </div>
      </div>

      <!-- Card Metadata / IP -->
      <div class="mt-2 pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-slate-400">
        <span class="truncate max-w-[110px]" title="${mac.ip || 'Sem IP'}">
          ${mac.ip || '---.---.---.---'}
        </span>
        <div class="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1 text-indigo-400">
          <i data-lucide="chevron-right" class="w-3.5 h-3.5"></i>
        </div>
      </div>
    </div>
  `;
}

function renderMiniMacCard(mac) {
  const isOnline = mac.status === 'online';
  const isLocal = !!mac.is_local || mac.id === 'mac403';
  const bgClass = isLocal ? 'bg-purple-950/60 border-purple-500/40' : (isOnline ? 'bg-emerald-950/40 border-emerald-500/30' : 'bg-slate-900 border-slate-800 opacity-60');

  return `
    <div onclick="openMacModal('${mac.id}')" class="p-1.5 rounded-lg border ${bgClass} cursor-pointer hover:border-indigo-500 transition-all text-center">
      <div class="text-[10px] font-mono font-bold text-slate-200">${mac.mac_id || `M${mac.number}`}</div>
      <div class="text-[8px] font-mono text-slate-400 truncate">${mac.ip ? mac.ip.split('.').slice(2).join('.') : 'off'}</div>
    </div>
  `;
}

/* ==========================================================================
   MAC MODAL & SCRIPT EXECUTION
   ========================================================================== */
function openMacModal(deviceId) {
  const device = getDeviceById(deviceId);
  if (!device) return;

  state.selectedDevice = device;

  const isLocal = !!device.is_local || device.id === 'mac403';
  const isOnline = device.status === 'online';

  document.getElementById('modal-mac-title').textContent = device.mac_id || `MAC${device.number}`;
  document.getElementById('modal-mac-subtitle').textContent = `IP: ${device.ip || 'Não detectado'} • MAC: ${device.mac_address || 'N/D'} • Host: ${device.hostname || 'N/D'}`;
  
  const statusBadge = document.getElementById('modal-mac-status-badge');
  statusBadge.textContent = isOnline ? 'Online' : 'Offline';
  statusBadge.className = isOnline ? 'px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-400 border border-slate-700';

  const localBadge = document.getElementById('modal-mac-local-badge');
  if (isLocal) localBadge.classList.remove('hidden');
  else localBadge.classList.add('hidden');

  document.getElementById('modal-exec-user').textContent = device.ssh_user || `mac${device.number}`;
  
  // Reset outputs
  document.getElementById('modal-exec-output-container').classList.add('hidden');
  document.getElementById('modal-exec-output').textContent = '';

  document.getElementById('mac-detail-modal').classList.remove('hidden');
  lucide.createIcons();
}

function closeMacModal() {
  document.getElementById('mac-detail-modal').classList.add('hidden');
  state.selectedDevice = null;
}

function getDeviceById(deviceId) {
  if (!state.roomsData) return null;
  const all = [
    ...(state.roomsData.room4?.rows.flatMap(r => [...r.leftGroup, ...r.rightGroup]) || []),
    ...(state.roomsData.room3?.rows.flatMap(r => [...r.leftGroup, ...r.rightGroup]) || [])
  ];
  return all.find(d => d.id === deviceId);
}

function populateRoutineDropdowns() {
  const modalSelect = document.getElementById('modal-routine-select');
  const batchSelect = document.getElementById('batch-routine-select');

  const optionsHtml = `
    <option value="">-- Selecione uma Rotina Pronta --</option>
    ${state.routines.map(r => `
      <option value="${r.id}">[${r.category}] ${escapeHtml(r.name)} ${r.is_sudo ? '(Sudo)' : ''}</option>
    `).join('')}
  `;

  if (modalSelect) modalSelect.innerHTML = optionsHtml;
  if (batchSelect) batchSelect.innerHTML = optionsHtml;
}

function onRoutineSelectChange() {
  const select = document.getElementById('modal-routine-select');
  const routineId = select.value;
  if (!routineId) return;

  const routine = state.routines.find(r => r.id === Number(routineId));
  if (routine) {
    document.getElementById('modal-script-input').value = routine.script;
    document.getElementById('modal-sudo-check').checked = !!routine.is_sudo;
  }
}

async function runScriptOnSelectedMac() {
  if (!state.selectedDevice) return;

  const script = document.getElementById('modal-script-input').value.trim();
  const isSudo = document.getElementById('modal-sudo-check').checked;
  const routineSelect = document.getElementById('modal-routine-select');
  const routineId = routineSelect.value ? Number(routineSelect.value) : null;

  if (!script) {
    showToast('Por favor, informe ou selecione um script para executar.', 'warning');
    return;
  }

  const btn = document.getElementById('btn-run-mac-script');
  const outputContainer = document.getElementById('modal-exec-output-container');
  const outputPre = document.getElementById('modal-exec-output');
  const timeSpan = document.getElementById('modal-exec-time');
  const dot = document.getElementById('modal-exec-dot');

  btn.disabled = true;
  btn.classList.add('opacity-50', 'cursor-not-allowed');
  outputContainer.classList.remove('hidden');
  outputPre.textContent = 'Enviando comando para o MacBook...\n';
  timeSpan.textContent = 'Executando...';
  dot.className = 'w-2 h-2 rounded-full bg-amber-400 animate-pulse';

  try {
    const res = await fetch('/api/routines/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: state.selectedDevice.id,
        routineId,
        script,
        is_sudo: isSudo
      })
    });

    const result = await res.json();
    timeSpan.textContent = `${result.durationMs || 0} ms`;

    if (result.status === 'success') {
      dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
      outputPre.textContent = result.stdout || '[Comando executado com sucesso sem saída de texto]';
      showToast(`Executado com sucesso em ${state.selectedDevice.mac_id}!`, 'success');
    } else {
      dot.className = 'w-2 h-2 rounded-full bg-rose-400';
      outputPre.textContent = (result.stdout ? result.stdout + '\n' : '') + (result.stderr || 'Falha na execução');
      showToast(`Falha na execução em ${state.selectedDevice.mac_id}`, 'error');
    }
  } catch (err) {
    dot.className = 'w-2 h-2 rounded-full bg-rose-400';
    outputPre.textContent = `Erro de requisição: ${err.message}`;
    showToast(`Erro: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.classList.remove('opacity-50', 'cursor-not-allowed');
  }
}

function launchTerminalFromModal() {
  if (!state.selectedDevice) return;
  const dev = state.selectedDevice;
  closeMacModal();

  if (dev.is_local || dev.id === 'mac403') {
    openLocalTerminal();
  } else {
    openSshTerminal(dev);
  }
}

/* ==========================================================================
   TERMINAL (XTERM.JS + WEBSOCKET) - DEDICATED TAB & POPUP MODAL
   ========================================================================== */

/**
 * Inicializa o Emulador de Terminal Dedicado na aba do MacBook
 */
function initDedicatedTerminal() {
  const container = document.getElementById('dedicated-xterm-container');
  if (!container) return;

  if (state.dedicatedTerminal.xterm) {
    if (state.dedicatedTerminal.fitAddon) {
      state.dedicatedTerminal.fitAddon.fit();
    }
    return;
  }

  const term = new Terminal({
    cursorBlink: true,
    fontFamily: '"JetBrains Mono", Menlo, "DejaVu Sans Mono", Consolas, monospace',
    fontSize: state.dedicatedTerminal.fontSize || 13,
    lineHeight: 1.2,
    theme: {
      background: '#0c1017',
      foreground: '#e2e8f0',
      cursor: '#a855f7',
      selectionBackground: 'rgba(168, 85, 247, 0.35)',
      black: '#1e293b',
      red: '#ef4444',
      green: '#10b981',
      yellow: '#f59e0b',
      blue: '#3b82f6',
      magenta: '#a855f7',
      cyan: '#06b6d4',
      white: '#f8fafc',
      brightBlack: '#475569',
      brightRed: '#f87171',
      brightGreen: '#34d399',
      brightYellow: '#fbbf24',
      brightBlue: '#60a5fa',
      brightMagenta: '#c084fc',
      brightCyan: '#22d3ee',
      brightWhite: '#ffffff'
    }
  });

  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(new WebLinksAddon.WebLinksAddon());

  term.open(container);
  fitAddon.fit();

  state.dedicatedTerminal.xterm = term;
  state.dedicatedTerminal.fitAddon = fitAddon;

  // Envia teclas digitadas para o WebSocket
  term.onData(data => {
    if (state.dedicatedTerminal.ws && state.dedicatedTerminal.ws.readyState === WebSocket.OPEN) {
      state.dedicatedTerminal.ws.send(JSON.stringify({ type: 'data', data }));
    }
  });

  connectDedicatedTerminalWs();

  // Resize listener
  window.addEventListener('resize', () => {
    if (state.activeTab === 'terminal' && state.dedicatedTerminal.fitAddon) {
      state.dedicatedTerminal.fitAddon.fit();
      if (state.dedicatedTerminal.ws && state.dedicatedTerminal.ws.readyState === WebSocket.OPEN) {
        state.dedicatedTerminal.ws.send(JSON.stringify({
          type: 'resize',
          cols: state.dedicatedTerminal.xterm.cols,
          rows: state.dedicatedTerminal.xterm.rows
        }));
      }
    }
  });
}

function connectDedicatedTerminalWs() {
  if (state.dedicatedTerminal.ws) {
    try { state.dedicatedTerminal.ws.close(); } catch (e) {}
  }

  const badge = document.getElementById('tab-terminal-badge');
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws/terminal`;
  const ws = new WebSocket(wsUrl);
  state.dedicatedTerminal.ws = ws;

  ws.onopen = () => {
    state.dedicatedTerminal.isConnected = true;
    if (badge) {
      badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span> PTY Ativo`;
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1.5';
    }

    ws.send(JSON.stringify({
      type: 'init',
      mode: 'local',
      cols: state.dedicatedTerminal.xterm?.cols || 80,
      rows: state.dedicatedTerminal.xterm?.rows || 24
    }));
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'data') {
        state.dedicatedTerminal.xterm?.write(msg.data);
      } else if (msg.type === 'status') {
        state.dedicatedTerminal.xterm?.writeln(`\x1b[35m[SISTEMA] ${msg.message}\x1b[0m`);
      } else if (msg.type === 'error') {
        state.dedicatedTerminal.xterm?.writeln(`\x1b[31m[ERRO] ${msg.message}\x1b[0m`);
        if (badge) {
          badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span> Erro`;
          badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-rose-500/10 text-rose-400 border border-rose-500/20 flex items-center gap-1.5';
        }
      }
    } catch (e) {
      state.dedicatedTerminal.xterm?.write(event.data);
    }
  };

  ws.onclose = () => {
    state.dedicatedTerminal.isConnected = false;
    if (badge) {
      badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-slate-500"></span> Encerrado`;
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-slate-800 text-slate-400 border border-slate-700 flex items-center gap-1.5';
    }
  };

  ws.onerror = () => {
    state.dedicatedTerminal.isConnected = false;
    if (badge) {
      badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span> Falha`;
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-rose-500/10 text-rose-400 border border-rose-500/20 flex items-center gap-1.5';
    }
  };
}

function sendQuickCommand(cmd) {
  if (state.dedicatedTerminal.ws && state.dedicatedTerminal.ws.readyState === WebSocket.OPEN) {
    state.dedicatedTerminal.ws.send(JSON.stringify({ type: 'data', data: cmd }));
    if (state.dedicatedTerminal.xterm) {
      state.dedicatedTerminal.xterm.focus();
    }
  } else {
    showToast('Terminal local não conectado.', 'warning');
  }
}

function adjustTerminalFontSize(delta) {
  if (!state.dedicatedTerminal.xterm) return;
  let newSize = (state.dedicatedTerminal.fontSize || 13) + delta;
  if (newSize < 10) newSize = 10;
  if (newSize > 24) newSize = 24;

  state.dedicatedTerminal.fontSize = newSize;
  state.dedicatedTerminal.xterm.options.fontSize = newSize;
  state.dedicatedTerminal.fitAddon.fit();
}

function clearDedicatedTerminal() {
  if (state.dedicatedTerminal.xterm) {
    state.dedicatedTerminal.xterm.clear();
    state.dedicatedTerminal.xterm.focus();
  }
}

function reconnectDedicatedTerminal() {
  if (state.dedicatedTerminal.xterm) {
    state.dedicatedTerminal.xterm.reset();
  }
  connectDedicatedTerminalWs();
  showToast('Sessão local reiniciada!', 'info');
}

/**
 * Inicializa o Modal de Terminal (para SSH ou Popups)
 */
function initXterm() {
  const container = document.getElementById('xterm-container');
  if (!container) return;

  state.terminal.xterm = new Terminal({
    cursorBlink: true,
    fontFamily: '"JetBrains Mono", monospace',
    fontSize: 13,
    lineHeight: 1.2,
    theme: {
      background: '#0c1017',
      foreground: '#e2e8f0',
      cursor: '#818cf8',
      selectionBackground: 'rgba(99, 102, 241, 0.3)',
      black: '#1e293b',
      red: '#ef4444',
      green: '#10b981',
      yellow: '#f59e0b',
      blue: '#3b82f6',
      magenta: '#a855f7',
      cyan: '#06b6d4',
      white: '#f8fafc'
    }
  });

  state.terminal.fitAddon = new FitAddon.FitAddon();
  state.terminal.xterm.loadAddon(state.terminal.fitAddon);
  state.terminal.xterm.loadAddon(new WebLinksAddon.WebLinksAddon());

  state.terminal.xterm.open(container);
  state.terminal.fitAddon.fit();

  // Enviar dados para o WebSocket modal
  state.terminal.xterm.onData(data => {
    if (state.terminal.ws && state.terminal.ws.readyState === WebSocket.OPEN) {
      state.terminal.ws.send(JSON.stringify({ type: 'data', data }));
    }
  });

  window.addEventListener('resize', () => {
    if (state.terminal.fitAddon && !document.getElementById('terminal-modal').classList.contains('hidden')) {
      state.terminal.fitAddon.fit();
      if (state.terminal.ws && state.terminal.ws.readyState === WebSocket.OPEN) {
        state.terminal.ws.send(JSON.stringify({
          type: 'resize',
          cols: state.terminal.xterm.cols,
          rows: state.terminal.xterm.rows
        }));
      }
    }
  });
}

function openLocalTerminal() {
  // Muda diretamente para a aba do terminal
  switchTab('terminal');
}

function openSshTerminal(device) {
  state.terminal.currentSession = {
    mode: 'ssh',
    deviceId: device.id,
    host: device.ip,
    username: device.ssh_user || `mac${device.number}`
  };
  document.getElementById('terminal-modal-title').textContent = `SSH: ${device.ssh_user || `mac${device.number}`}@${device.ip || 'Host'} (${device.mac_id || `MAC${device.number}`})`;
  document.getElementById('terminal-session-type').textContent = 'Modo: SSH Interativo';
  document.getElementById('terminal-auth-user').textContent = `Usuário: ${device.ssh_user || `mac${device.number}`} (senha: ctibauru)`;
  showTerminalModal();
  connectTerminalWs({
    mode: 'ssh',
    deviceId: device.id,
    host: device.ip,
    username: device.ssh_user || `mac${device.number}`,
    password: device.ssh_pass || 'ctibauru'
  });
}

function showTerminalModal() {
  document.getElementById('terminal-modal').classList.remove('hidden');
  setTimeout(() => {
    if (state.terminal.fitAddon) state.terminal.fitAddon.fit();
    if (state.terminal.xterm) state.terminal.xterm.focus();
  }, 100);
}

function closeTerminal() {
  document.getElementById('terminal-modal').classList.add('hidden');
  if (state.terminal.ws) {
    state.terminal.ws.close();
    state.terminal.ws = null;
  }
}

function clearTerminalScreen() {
  if (state.terminal.xterm) {
    state.terminal.xterm.clear();
  }
}

function reconnectTerminal() {
  if (state.terminal.currentSession) {
    connectTerminalWs(state.terminal.currentSession);
  }
}

function toggleTerminalFullscreen() {
  const modal = document.querySelector('#terminal-modal > div');
  if (!modal) return;

  state.terminal.isFullscreen = !state.terminal.isFullscreen;
  if (state.terminal.isFullscreen) {
    modal.classList.remove('max-w-5xl', 'h-[80vh]', 'rounded-2xl');
    modal.classList.add('w-full', 'h-full', 'rounded-none');
  } else {
    modal.classList.add('max-w-5xl', 'h-[80vh]', 'rounded-2xl');
    modal.classList.remove('w-full', 'h-full', 'rounded-none');
  }

  setTimeout(() => {
    if (state.terminal.fitAddon) state.terminal.fitAddon.fit();
  }, 150);
}

function connectTerminalWs(initPayload) {
  if (state.terminal.ws) {
    state.terminal.ws.close();
  }

  if (state.terminal.xterm) {
    state.terminal.xterm.reset();
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws/terminal`;
  const ws = new WebSocket(wsUrl);
  state.terminal.ws = ws;

  const badge = document.getElementById('terminal-connection-badge');

  ws.onopen = () => {
    badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span> Conectado`;
    badge.className = 'px-2.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono flex items-center gap-1.5';

    ws.send(JSON.stringify({
      type: 'init',
      cols: state.terminal.xterm.cols || 80,
      rows: state.terminal.xterm.rows || 24,
      ...initPayload
    }));
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'data') {
        state.terminal.xterm.write(msg.data);
      } else if (msg.type === 'status') {
        state.terminal.xterm.writeln(`\x1b[36m[STATUS] ${msg.message}\x1b[0m`);
      } else if (msg.type === 'error') {
        state.terminal.xterm.writeln(`\x1b[31m[ERRO] ${msg.message}\x1b[0m`);
        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span> Erro`;
        badge.className = 'px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/20 font-mono flex items-center gap-1.5';
      }
    } catch (e) {
      state.terminal.xterm.write(event.data);
    }
  };

  ws.onclose = () => {
    badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-slate-500"></span> Desconectado`;
    badge.className = 'px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700 font-mono flex items-center gap-1.5';
  };

  ws.onerror = () => {
    badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span> Falha`;
    badge.className = 'px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/20 font-mono flex items-center gap-1.5';
  };
}

/* ==========================================================================
   EVENT WEBSOCKET (REAL-TIME BROADCASTS)
   ========================================================================== */
function initEventsWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws/events`;
  const ws = new WebSocket(wsUrl);
  state.eventsWs = ws;

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      handleBroadcastEvent(msg);
    } catch (e) {
      console.error('[-] Erro ao decodificar evento ws:', e);
    }
  };

  ws.onclose = () => {
    setTimeout(initEventsWebSocket, 3000);
  };
}

function handleBroadcastEvent({ type, payload }) {
  if (type === 'scan_progress') {
    updateScanProgress(payload.status, payload.progress);
  } else if (type === 'scan_done') {
    hideScanProgress();
    showToast(`Varredura concluída! ${payload.results?.length || 0} Macs mapeados.`, 'success');
    fetchRooms();
  } else if (type === 'scan_error') {
    hideScanProgress();
    showToast(`Erro na varredura: ${payload.message}`, 'error');
  } else if (type === 'exec_device_finish') {
    if (state.activeTab === 'history') {
      loadHistory();
    }
  } else if (type === 'exec_batch_finish') {
    showToast(`Execução em lote finalizada (${payload.results?.length || 0} dispositivos)!`, 'success');
  }
}

/* ==========================================================================
   NETWORK SCANNER
   ========================================================================== */
async function triggerNetworkScan() {
  if (state.isScanning) return;

  try {
    state.isScanning = true;
    updateScanProgress('Iniciando varredura ARP na sub-rede...', 10);

    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.error || 'Falha ao iniciar varredura');
    }

    showToast('Varredura de rede iniciada em segundo plano...', 'info');
  } catch (err) {
    state.isScanning = false;
    hideScanProgress();
    showToast(err.message, 'error');
  }
}

function updateScanProgress(statusText, percent) {
  const bar = document.getElementById('global-progress-bar');
  const statusElem = document.getElementById('progress-status-text');
  const percentElem = document.getElementById('progress-percent');
  const fillElem = document.getElementById('progress-fill');
  const btnText = document.getElementById('scan-btn-text');
  const scanIcon = document.getElementById('scan-icon');

  bar.classList.remove('hidden');
  statusElem.innerHTML = `<span class="w-2 h-2 rounded-full bg-cyan-400 animate-ping"></span> ${escapeHtml(statusText)}`;
  percentElem.textContent = `${percent}%`;
  fillElem.style.width = `${percent}%`;

  btnText.textContent = 'Escaneando...';
  scanIcon.classList.add('animate-spin');
}

function hideScanProgress() {
  state.isScanning = false;
  const bar = document.getElementById('global-progress-bar');
  const btnText = document.getElementById('scan-btn-text');
  const scanIcon = document.getElementById('scan-icon');

  bar.classList.add('hidden');
  btnText.textContent = 'Escanear Rede';
  scanIcon.classList.remove('animate-spin');
}

/* ==========================================================================
   BATCH EXECUTION MODAL
   ========================================================================== */
function openBatchModal() {
  populateRoutineDropdowns();
  document.getElementById('batch-modal').classList.remove('hidden');
  document.getElementById('batch-results-container').classList.add('hidden');
  lucide.createIcons();
}

function closeBatchModal() {
  document.getElementById('batch-modal').classList.add('hidden');
}

function setBatchTarget(target) {
  state.batchTarget = target;
  document.querySelectorAll('.batch-target-btn').forEach(btn => {
    btn.classList.remove('active', 'border-indigo-500/50', 'bg-indigo-600/10');
    btn.classList.add('border-slate-800', 'bg-slate-950');
  });

  const activeBtn = document.getElementById(`batch-target-${target}`);
  if (activeBtn) {
    activeBtn.classList.add('active', 'border-indigo-500/50', 'bg-indigo-600/10');
    activeBtn.classList.remove('border-slate-800', 'bg-slate-950');
  }
}

function onBatchRoutineSelectChange() {
  const select = document.getElementById('batch-routine-select');
  const routineId = select.value;
  if (!routineId) return;

  const routine = state.routines.find(r => r.id === Number(routineId));
  if (routine) {
    document.getElementById('batch-script-input').value = routine.script;
  }
}

async function startBatchExecution() {
  const routineSelect = document.getElementById('batch-routine-select');
  const scriptInput = document.getElementById('batch-script-input').value.trim();
  const routineId = routineSelect.value ? Number(routineSelect.value) : null;

  if (!scriptInput && !routineId) {
    showToast('Selecione uma rotina ou insira um script.', 'warning');
    return;
  }

  const btn = document.getElementById('btn-start-batch');
  btn.disabled = true;
  btn.classList.add('opacity-50', 'cursor-not-allowed');

  const resultsContainer = document.getElementById('batch-results-container');
  const resultsList = document.getElementById('batch-results-list');
  const countSpan = document.getElementById('batch-progress-count');

  resultsContainer.classList.remove('hidden');
  resultsList.innerHTML = `<div class="col-span-4 text-center py-4 text-slate-400 text-xs">Iniciando execução paralela nos MacBooks...</div>`;
  countSpan.textContent = 'Executando...';

  try {
    const payload = {
      routineId,
      script: scriptInput,
      is_sudo: true
    };

    if (state.batchTarget === 'room4') payload.room = 4;
    else if (state.batchTarget === 'room3') payload.room = 3;
    else if (state.batchTarget === 'all') {
      const allDevs = [
        ...(state.roomsData?.room4?.rows.flatMap(r => [...r.leftGroup, ...r.rightGroup]) || []),
        ...(state.roomsData?.room3?.rows.flatMap(r => [...r.leftGroup, ...r.rightGroup]) || [])
      ];
      payload.deviceIds = allDevs.map(d => d.id);
    }

    const res = await fetch('/api/routines/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    const results = data.results || (Array.isArray(data) ? data : [data]);

    countSpan.textContent = `${results.filter(r => r.status === 'success').length} / ${results.length} Sucessos`;

    resultsList.innerHTML = results.map(r => {
      const isOk = r.status === 'success';
      return `
        <div class="p-2 rounded-lg border ${isOk ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300' : 'bg-rose-950/40 border-rose-500/30 text-rose-300'} text-xs font-mono flex items-center justify-between">
          <span>${r.macId || r.deviceId}</span>
          <span class="font-bold">${isOk ? '✓' : '✗'}</span>
        </div>
      `;
    }).join('');

    showToast('Execução em lote concluída!', 'success');
  } catch (err) {
    showToast(`Erro na execução em massa: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.classList.remove('opacity-50', 'cursor-not-allowed');
  }
}

/* ==========================================================================
   ROUTINES MANAGEMENT (CRUD)
   ========================================================================== */
function renderRoutinesGrid() {
  const container = document.getElementById('routines-list-grid');
  if (!container) return;

  const filtered = state.currentCategoryFilter === 'ALL'
    ? state.routines
    : state.routines.filter(r => r.category === state.currentCategoryFilter);

  if (filtered.length === 0) {
    container.innerHTML = `<div class="col-span-3 text-center py-12 text-slate-500 text-sm">Nenhuma rotina cadastrada nesta categoria.</div>`;
    return;
  }

  container.innerHTML = filtered.map(r => `
    <div class="bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-2xl p-5 shadow-xl flex flex-col justify-between transition-all">
      <div>
        <div class="flex items-center justify-between gap-2 mb-3">
          <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
            ${escapeHtml(r.category)}
          </span>
          ${r.is_sudo ? `
            <span class="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/30 text-amber-300 text-[10px] font-bold">
              SUDO
            </span>
          ` : ''}
        </div>
        <h3 class="font-bold text-base text-white mb-1.5">${escapeHtml(r.name)}</h3>
        <p class="text-xs text-slate-400 mb-4 line-clamp-2">${escapeHtml(r.description || 'Sem descrição')}</p>
        
        <div class="bg-slate-950 rounded-xl p-3 border border-slate-800/80 mb-4">
          <pre class="text-[11px] font-mono text-emerald-300 max-h-24 overflow-y-auto whitespace-pre-wrap">${escapeHtml(r.script)}</pre>
        </div>
      </div>

      <div class="pt-3 border-t border-slate-800 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <button onclick="editRoutine(${r.id})" class="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 transition-all" title="Editar Rotina">
            <i data-lucide="edit-3" class="w-4 h-4"></i>
          </button>
          <button onclick="deleteRoutine(${r.id})" class="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-900/40 text-slate-400 hover:text-rose-400 transition-all" title="Excluir Rotina">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        </div>

        <button onclick="openBatchWithRoutine(${r.id})" class="px-3 py-1.5 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/30 text-indigo-300 font-semibold text-xs transition-all flex items-center gap-1.5">
          <i data-lucide="play" class="w-3.5 h-3.5 fill-current"></i>
          <span>Executar</span>
        </button>
      </div>
    </div>
  `).join('');

  lucide.createIcons();
}

function filterRoutines(category) {
  state.currentCategoryFilter = category;
  document.querySelectorAll('.routine-filter-btn').forEach(btn => {
    btn.classList.remove('active');
  });
  event.target.classList.add('active');
  renderRoutinesGrid();
}

function openNewRoutineModal() {
  document.getElementById('routine-modal-title').textContent = 'Adicionar Nova Rotina';
  document.getElementById('edit-routine-id').value = '';
  document.getElementById('routine-name-input').value = '';
  document.getElementById('routine-desc-input').value = '';
  document.getElementById('routine-script-code').value = '';
  document.getElementById('routine-category-input').value = 'Geral';
  document.getElementById('routine-sudo-input').checked = false;

  document.getElementById('routine-modal').classList.remove('hidden');
}

function editRoutine(routineId) {
  const routine = state.routines.find(r => r.id === routineId);
  if (!routine) return;

  document.getElementById('routine-modal-title').textContent = 'Editar Rotina';
  document.getElementById('edit-routine-id').value = routine.id;
  document.getElementById('routine-name-input').value = routine.name;
  document.getElementById('routine-desc-input').value = routine.description || '';
  document.getElementById('routine-script-code').value = routine.script;
  document.getElementById('routine-category-input').value = routine.category || 'Geral';
  document.getElementById('routine-sudo-input').checked = !!routine.is_sudo;

  document.getElementById('routine-modal').classList.remove('hidden');
}

function closeRoutineModal() {
  document.getElementById('routine-modal').classList.add('hidden');
}

async function saveRoutineForm() {
  const id = document.getElementById('edit-routine-id').value;
  const name = document.getElementById('routine-name-input').value.trim();
  const description = document.getElementById('routine-desc-input').value.trim();
  const script = document.getElementById('routine-script-code').value.trim();
  const category = document.getElementById('routine-category-input').value;
  const is_sudo = document.getElementById('routine-sudo-input').checked;

  if (!name || !script) {
    showToast('Nome e Script são obrigatórios.', 'warning');
    return;
  }

  try {
    const url = id ? `/api/routines/${id}` : '/api/routines';
    const method = id ? 'PUT' : 'POST';

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description, script, category, is_sudo })
    });

    if (!res.ok) throw new Error('Falha ao salvar rotina');

    showToast(id ? 'Rotina atualizada!' : 'Rotina criada com sucesso!', 'success');
    closeRoutineModal();
    await fetchRoutines();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteRoutine(id) {
  if (!confirm('Tem certeza que deseja excluir esta rotina?')) return;
  try {
    const res = await fetch(`/api/routines/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Falha ao excluir rotina');
    showToast('Rotina excluída com sucesso!', 'success');
    await fetchRoutines();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function openBatchWithRoutine(routineId) {
  openBatchModal();
  const select = document.getElementById('batch-routine-select');
  select.value = routineId;
  onBatchRoutineSelectChange();
}

function saveCurrentScriptToRoutines() {
  const script = document.getElementById('modal-script-input').value.trim();
  const is_sudo = document.getElementById('modal-sudo-check').checked;

  if (!script) {
    showToast('Insira um script no campo antes de salvar.', 'warning');
    return;
  }

  const name = prompt('Nome da nova rotina:', `Rotina ${new Date().toLocaleDateString()}`);
  if (!name) return;

  openNewRoutineModal();
  document.getElementById('routine-name-input').value = name;
  document.getElementById('routine-script-code').value = script;
  document.getElementById('routine-sudo-input').checked = is_sudo;
}

/* ==========================================================================
   HELPERS & TOASTS
   ========================================================================== */
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  const colors = {
    success: 'bg-emerald-950 border-emerald-500/40 text-emerald-200',
    error: 'bg-rose-950 border-rose-500/40 text-rose-200',
    warning: 'bg-amber-950 border-amber-500/40 text-amber-200',
    info: 'bg-slate-900 border-slate-700 text-slate-200'
  };

  toast.className = `p-3.5 rounded-xl border shadow-2xl text-xs font-medium flex items-center gap-2.5 transition-all duration-300 animate-in fade-in slide-in-from-bottom-2 ${colors[type] || colors.info}`;
  toast.innerHTML = `
    <i data-lucide="${type === 'success' ? 'check-circle-2' : (type === 'error' ? 'alert-circle' : 'info')}" class="w-4 h-4 flex-shrink-0"></i>
    <span>${escapeHtml(message)}</span>
  `;

  container.appendChild(toast);
  lucide.createIcons();

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
