import express from 'express';
import cors from 'cors';
import http from 'http';
import { WebSocketServer } from 'ws';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';

import { initDatabase, routinesRepo, devicesRepo, logsRepo } from './db.js';
import scanner from './scanner.js';
import executor from './executor.js';
import { setupTerminalWebSocket } from './terminal.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Inicializa banco de dados SQLite
initDatabase();

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Servidor WebSocket
const wssTerminal = new WebSocketServer({ noServer: true });
const wssEvents = new WebSocketServer({ noServer: true });

setupTerminalWebSocket(wssTerminal);

// WebSocket para eventos e telemetria em tempo real
const eventClients = new Set();
wssEvents.on('connection', (ws) => {
  eventClients.add(ws);
  ws.on('close', () => eventClients.delete(ws));
});

function broadcastEvent(type, payload) {
  const message = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  for (const client of eventClients) {
    if (client.readyState === 1) {
      client.send(message);
    }
  }
}

// Escuta eventos do scanner e executor
scanner.on('progress', (data) => broadcastEvent('scan_progress', data));
scanner.on('done', (data) => broadcastEvent('scan_done', data));
scanner.on('error', (err) => broadcastEvent('scan_error', { message: err.message }));

executor.on('stream', (data) => broadcastEvent('exec_stream', data));
executor.on('device_start', (data) => broadcastEvent('exec_device_start', data));
executor.on('device_finish', (data) => broadcastEvent('exec_device_finish', data));
executor.on('batch_start', (data) => broadcastEvent('exec_batch_start', data));
executor.on('batch_finish', (data) => broadcastEvent('exec_batch_finish', data));

// Rotas de API

/**
 * Informações do Sistema Local
 */
app.get('/api/system', (req, res) => {
  const net = scanner.getActiveSubnet();
  res.json({
    hostname: os.hostname(),
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    uptime: os.uptime(),
    totalmem: os.totalmem(),
    freemem: os.freemem(),
    userInfo: os.userInfo(),
    network: net,
    runningAsRoot: process.getuid ? process.getuid() === 0 : false
  });
});

/**
 * Listagem de Dispositivos
 */
app.get('/api/devices', (req, res) => {
  try {
    const devices = devicesRepo.getAll();
    res.json(devices);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Mapeamento das Salas (Sala 4 e Sala 3)
 */
app.get('/api/rooms', (req, res) => {
  try {
    const devices = devicesRepo.getAll();
    const deviceMap = new Map(devices.map(d => [d.id, d]));

    // Sala 4: 5 fileiras (402 a 418, total 17 Macs)
    // Filas 1 a 4: 3 Macs à esquerda + 1 Mac à direita
    // Fila 5: 1 Mac (418) à esquerda
    const room4Rows = [];
    let num4 = 402;
    for (let r = 1; r <= 5; r++) {
      const leftCol = [];
      const rightCol = [];

      if (r <= 4) {
        for (let c = 1; c <= 3; c++) {
          if (num4 <= 418) {
            const id = `mac${num4}`;
            leftCol.push(deviceMap.get(id) || {
              id,
              mac_id: `MAC${num4}`,
              room: 4,
              number: num4,
              row: r,
              col: c,
              status: 'offline'
            });
            num4++;
          }
        }
        if (num4 <= 418) {
          const rightId = `mac${num4}`;
          rightCol.push(deviceMap.get(rightId) || {
            id: rightId,
            mac_id: `MAC${num4}`,
            room: 4,
            number: num4,
            row: r,
            col: 4,
            status: 'offline'
          });
          num4++;
        }
      } else {
        // Fila 5: apenas MAC418 na esquerda
        if (num4 <= 418) {
          const id = `mac${num4}`;
          leftCol.push(deviceMap.get(id) || {
            id,
            mac_id: `MAC${num4}`,
            room: 4,
            number: num4,
            row: r,
            col: 1,
            status: 'offline'
          });
          num4++;
        }
      }

      room4Rows.push({
        rowNumber: r,
        leftGroup: leftCol,
        rightGroup: rightCol
      });
    }

    // Sala 3 (Espelhada): 5 fileiras (302 a 318, total 17 Macs)
    // Filas 1 a 4: 1 Mac à esquerda + 3 Macs à direita
    // Fila 5: 1 Mac (318) à esquerda
    const room3Rows = [];
    let num3 = 302;
    for (let r = 1; r <= 5; r++) {
      const leftCol = [];
      const rightCol = [];

      if (r <= 4) {
        if (num3 <= 318) {
          const leftId = `mac${num3}`;
          leftCol.push(deviceMap.get(leftId) || {
            id: leftId,
            mac_id: `MAC${num3}`,
            room: 3,
            number: num3,
            row: r,
            col: 1,
            status: 'offline'
          });
          num3++;
        }
        for (let c = 2; c <= 4; c++) {
          if (num3 <= 318) {
            const id = `mac${num3}`;
            rightCol.push(deviceMap.get(id) || {
              id,
              mac_id: `MAC${num3}`,
              room: 3,
              number: num3,
              row: r,
              col: c,
              status: 'offline'
            });
            num3++;
          }
        }
      } else {
        // Fila 5: apenas MAC318
        if (num3 <= 318) {
          const leftId = `mac${num3}`;
          leftCol.push(deviceMap.get(leftId) || {
            id: leftId,
            mac_id: `MAC${num3}`,
            room: 3,
            number: num3,
            row: r,
            col: 1,
            status: 'offline'
          });
          num3++;
        }
      }

      room3Rows.push({
        rowNumber: r,
        leftGroup: leftCol,
        rightGroup: rightCol
      });
    }

    res.json({
      room4: {
        id: 4,
        name: 'Sala 4 (MAC402 - MAC418 | 17 MacBooks)',
        blackboardPosition: 'top',
        totalMacs: 17,
        rows: room4Rows
      },
      room3: {
        id: 3,
        name: 'Sala 3 (MAC302 - MAC318 | 17 MacBooks Espelhada)',
        blackboardPosition: 'top',
        totalMacs: 17,
        rows: room3Rows
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Atualizar dados ou credenciais de um dispositivo
 */
app.post('/api/devices/:id', (req, res) => {
  try {
    const updated = devicesRepo.update(req.params.id, req.body);
    broadcastEvent('device_updated', updated);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Iniciar varredura de rede
 */
app.post('/api/scan', async (req, res) => {
  const { subnet } = req.body;
  if (scanner.isScanning) {
    return res.status(409).json({ error: 'Varredura já está em andamento', status: scanner.getStatus() });
  }

  // Responde imediatamente e executa em background
  res.json({ message: 'Varredura iniciada em segundo plano', status: scanner.getStatus() });

  scanner.runScan(subnet).catch(err => {
    console.error('[-] Erro durante varredura em background:', err);
  });
});

/**
 * Status da varredura
 */
app.get('/api/scan/status', (req, res) => {
  res.json(scanner.getStatus());
});

/**
 * CRUD de Rotinas
 */
app.get('/api/routines', (req, res) => {
  try {
    res.json(routinesRepo.getAll());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/routines', (req, res) => {
  try {
    const { name, description, category, script, is_sudo } = req.body;
    if (!name || !script) {
      return res.status(400).json({ error: 'Nome e script são obrigatórios' });
    }
    const routine = routinesRepo.create({ name, description, category, script, is_sudo });
    broadcastEvent('routine_created', routine);
    res.status(201).json(routine);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/routines/:id', (req, res) => {
  try {
    const { name, description, category, script, is_sudo } = req.body;
    const routine = routinesRepo.update(Number(req.params.id), { name, description, category, script, is_sudo });
    broadcastEvent('routine_updated', routine);
    res.json(routine);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/routines/:id', (req, res) => {
  try {
    routinesRepo.delete(Number(req.params.id));
    broadcastEvent('routine_deleted', { id: Number(req.params.id) });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Executar Rotina / Script
 * Suporta:
 * - Dispositivo único (deviceId)
 * - Múltiplos dispositivos (deviceIds)
 * - Sala inteira (room = 3 ou 4)
 * - Rotina salva (routineId) ou script avulso (script)
 */
app.post('/api/routines/execute', async (req, res) => {
  try {
    const { deviceId, deviceIds, room, routineId, script, name, is_sudo, username, password } = req.body;

    let targetIds = [];
    if (deviceId) {
      targetIds = [deviceId];
    } else if (deviceIds && Array.isArray(deviceIds) && deviceIds.length > 0) {
      targetIds = deviceIds;
    } else if (room) {
      const roomDevices = devicesRepo.getByRoom(Number(room));
      targetIds = roomDevices.map(d => d.id);
    } else {
      return res.status(400).json({ error: 'Nenhum alvo especificado (deviceId, deviceIds ou room)' });
    }

    if (!routineId && !script) {
      return res.status(400).json({ error: 'Nenhuma rotina ou script especificado' });
    }

    if (targetIds.length === 1) {
      const singleTarget = targetIds[0];
      const result = await executor.executeOnDevice(singleTarget, routineId || script, {
        script,
        name,
        is_sudo,
        username,
        password
      });
      return res.json(result);
    } else {
      // Execução em lote
      const batchResult = await executor.executeBatch(targetIds, routineId || script, {
        script,
        name,
        is_sudo,
        username,
        password,
        concurrency: 5
      });
      return res.json(batchResult);
    }
  } catch (err) {
    console.error('[-] Erro ao executar rotina:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Histórico de Execuções
 */
app.get('/api/history', (req, res) => {
  try {
    const { deviceId, limit } = req.query;
    if (deviceId) {
      res.json(logsRepo.getByDevice(deviceId, limit ? Number(limit) : 20));
    } else {
      res.json(logsRepo.getAll(limit ? Number(limit) : 100));
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/history', (req, res) => {
  try {
    logsRepo.clear();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tratamento de Upgrade HTTP para WebSocket
server.on('upgrade', (request, socket, head) => {
  const { pathname } = new URL(request.url, `http://${request.headers.host}`);

  if (pathname === '/ws/terminal') {
    wssTerminal.handleUpgrade(request, socket, head, (ws) => {
      wssTerminal.emit('connection', ws, request);
    });
  } else if (pathname === '/ws/events') {
    wssEvents.handleUpgrade(request, socket, head, (ws) => {
      wssEvents.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`=======================================================`);
  console.log(` 🍎 MacLab Control API & Server rodando na porta ${PORT}`);
  console.log(` 🌐 Interface Web: http://localhost:${PORT}`);
  console.log(` 💻 Máquina Local: ${os.hostname()} (${scanner.getActiveSubnet()?.localIp || '127.0.0.1'})`);
  console.log(`=======================================================`);
});
