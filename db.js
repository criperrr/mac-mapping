import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import os from 'os';

const DB_PATH = path.resolve('data.db');
const db = new Database(DB_PATH);

// Habilita WAL mode para alta performance e concorrência
db.pragma('journal_mode = WAL');

export function initDatabase() {
  // Tabela de Rotinas
  db.exec(`
    CREATE TABLE IF NOT EXISTS routines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      category TEXT DEFAULT 'Geral',
      script TEXT NOT NULL,
      is_sudo INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Tabela de Dispositivos (MacBooks mapeados nas salas)
  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      mac_id TEXT NOT NULL,
      room INTEGER NOT NULL,
      number INTEGER NOT NULL,
      row INTEGER NOT NULL,
      col INTEGER NOT NULL,
      ip TEXT,
      mac_address TEXT,
      vendor TEXT DEFAULT 'Apple',
      hostname TEXT,
      model TEXT,
      osxvers TEXT,
      status TEXT DEFAULT 'offline',
      ssh_open INTEGER DEFAULT 0,
      ssh_user TEXT,
      ssh_pass TEXT DEFAULT 'ctibauru',
      is_local INTEGER DEFAULT 0,
      open_ports TEXT DEFAULT '[]',
      last_seen DATETIME,
      notes TEXT
    );
  `);

  // Tabela de Logs de Execução
  db.exec(`
    CREATE TABLE IF NOT EXISTS execution_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT,
      routine_id INTEGER,
      routine_name TEXT,
      target_device_id TEXT,
      target_name TEXT,
      ip TEXT,
      status TEXT DEFAULT 'running',
      script TEXT,
      stdout TEXT DEFAULT '',
      stderr TEXT DEFAULT '',
      exit_code INTEGER,
      duration_ms INTEGER,
      started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME
    );
  `);

  // Inserir rotinas padrão se a tabela estiver vazia
  seedDefaultRoutines();

  // Inserir layout padrão das salas se a tabela estiver vazia ou atualizar para 402..418 e 302..318
  seedDefaultDevices();

  // Sincronizar com mac-devices.json inicial se existir
  syncInitialJson();
}

function seedDefaultRoutines() {
  const count = db.prepare('SELECT COUNT(*) as count FROM routines').get().count;
  if (count === 0) {
    const defaultRoutines = [
      {
        name: 'Informações do Sistema',
        description: 'Coleta informações detalhadas de CPU, Memória, Disco, macOS e Bateria.',
        category: 'Diagnóstico',
        is_sudo: 0,
        script: `echo "=== INFORMAÇÕES DO MAC ==="
echo "Hostname: $(hostname)"
echo "Usuário: $(whoami)"
echo "macOS: $(sw_vers -productVersion) (Build $(sw_vers -buildVersion))"
echo "Uptime: $(uptime)"
echo "--- USO DE DISCO ---"
df -h / | awk 'NR==1 || NR==2'
echo "--- MEMÓRIA & CPU ---"
sysctl -n machdep.cpu.brand_string
echo "Memória Total: $(( $(sysctl -n hw.memsize) / 1024 / 1024 / 1024 )) GB"
if command -v pmset >/dev/null; then
  echo "--- BATERIA ---"
  pmset -g batt
fi`
      },
      {
        name: 'Limpar Caches de Usuário e Lixeira',
        description: 'Remove arquivos temporários, logs antigos e esvazia a lixeira do usuário.',
        category: 'Manutenção',
        is_sudo: 0,
        script: `echo "[+] Limpando caches do usuário $(whoami)..."
rm -rf ~/Library/Caches/* 2>/dev/null
rm -rf ~/.Trash/* 2>/dev/null
echo "[+] Limpeza de cache concluída com sucesso!"`
      },
      {
        name: 'Exibir Notificação na Tela do Mac',
        description: 'Envia um pop-up de aviso visível para o usuário que estiver usando o MacBook.',
        category: 'Mensagens',
        is_sudo: 0,
        script: `osascript -e 'display notification "Aviso do Administrador do Laboratório: Salve seus trabalhos." with title "Aviso do Laboratório" subtitle "MacLab Control"'
echo "[+] Notificação enviada para a tela do usuário."`
      },
      {
        name: 'Bloquear Tela do MacBook',
        description: 'Bloqueia a sessão imediatamente (Lock Screen).',
        category: 'Segurança',
        is_sudo: 0,
        script: `/System/Library/CoreServices/Menu\\ Extras/User.menu/Contents/Resources/CGSession -suspend 2>/dev/null || pmset displaysleepnow
echo "[+] Tela do MacBook bloqueada."`
      },
      {
        name: 'Verificar Espaço em Disco Detalhado',
        description: 'Lista uso de todas as partições montadas.',
        category: 'Diagnóstico',
        is_sudo: 0,
        script: `df -h`
      },
      {
        name: 'Reiniciar Finder e Dock',
        description: 'Recarrega a interface gráfica do usuário sem reiniciar a máquina.',
        category: 'Manutenção',
        is_sudo: 0,
        script: `killall Dock Finder
echo "[+] Dock e Finder reiniciados."`
      },
      {
        name: 'Verificar Portas e Conexões Ativas',
        description: 'Lista conexões de rede ativas e portas em escuta.',
        category: 'Rede',
        is_sudo: 0,
        script: `netstat -anp tcp | grep LISTEN`
      },
      {
        name: 'Reiniciar MacBook (Reboot)',
        description: 'Reinicia o computador com privilégios de administrador.',
        category: 'Sistema',
        is_sudo: 1,
        script: `sudo shutdown -r now`
      },
      {
        name: 'Desligar MacBook (Shutdown)',
        description: 'Desliga o computador imediatamente.',
        category: 'Sistema',
        is_sudo: 1,
        script: `sudo shutdown -h now`
      }
    ];

    const insert = db.prepare(`
      INSERT INTO routines (name, description, category, script, is_sudo)
      VALUES (@name, @description, @category, @script, @is_sudo)
    `);

    for (const r of defaultRoutines) {
      insert.run(r);
    }
  }
}

function seedDefaultDevices() {
  // Remove dispositivos antigos fora da faixa 402..418 e 302..318
  db.exec(`
    DELETE FROM devices 
    WHERE (number < 402 AND number >= 400) OR number > 418
       OR (number < 302 AND number >= 300) OR number > 318
       OR (number < 300 OR number > 499);
  `);

  const insertOrIgnore = db.prepare(`
    INSERT OR IGNORE INTO devices (id, mac_id, room, number, row, col, ssh_user, ssh_pass)
    VALUES (@id, @mac_id, @room, @number, @row, @col, @ssh_user, @ssh_pass)
  `);

  // Sala 4: MAC402 a MAC418 (17 MacBooks)
  // Fileira 1: 402, 403, 404 [corredor] 405
  // Fileira 2: 406, 407, 408 [corredor] 409
  // Fileira 3: 410, 411, 412 [corredor] 413
  // Fileira 4: 414, 415, 416 [corredor] 417
  // Fileira 5: 418 [corredor] (vazio)
  let num4 = 402;
  for (let r = 1; r <= 5; r++) {
    for (let c = 1; c <= 4; c++) {
      if (num4 > 418) break;
      const id = `mac${num4}`;
      insertOrIgnore.run({
        id,
        mac_id: `MAC${num4}`,
        room: 4,
        number: num4,
        row: r,
        col: c,
        ssh_user: `mac${num4}`,
        ssh_pass: 'ctibauru'
      });
      num4++;
    }
  }

  // Sala 3 (Espelhada): MAC302 a MAC318 (17 MacBooks)
  // Fileira 1: 302 [corredor] 303, 304, 305
  // Fileira 2: 306 [corredor] 307, 308, 309
  // Fileira 3: 310 [corredor] 311, 312, 313
  // Fileira 4: 314 [corredor] 315, 316, 317
  // Fileira 5: 318 [corredor] (vazio)
  let num3 = 302;
  for (let r = 1; r <= 5; r++) {
    for (let c = 1; c <= 4; c++) {
      if (num3 > 318) break;
      const id = `mac${num3}`;
      insertOrIgnore.run({
        id,
        mac_id: `MAC${num3}`,
        room: 3,
        number: num3,
        row: r,
        col: c,
        ssh_user: `mac${num3}`,
        ssh_pass: 'ctibauru'
      });
      num3++;
    }
  }

  // Define mac403 como local
  db.prepare(`UPDATE devices SET is_local = 1 WHERE id = 'mac403'`).run();
}

export function syncInitialJson() {
  const jsonPath = path.resolve('mac-devices.json');
  if (fs.existsSync(jsonPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      updateDevicesFromScan(data);
    } catch (e) {
      console.error('[-] Erro ao carregar mac-devices.json inicial:', e);
    }
  }
}

export function updateDevicesFromScan(scanResults) {
  const updateDevice = db.prepare(`
    UPDATE devices SET
      ip = @ip,
      mac_address = @mac,
      vendor = @vendor,
      hostname = @hostname,
      model = @model,
      osxvers = @osxvers,
      status = @status,
      ssh_open = @ssh_open,
      is_local = @is_local,
      open_ports = @open_ports,
      last_seen = CURRENT_TIMESTAMP
    WHERE id = @id
  `);

  const seenIds = new Set();

  for (const item of scanResults) {
    let macNumber = null;

    // 1. Extração por NetBIOS (ex: MAC402, MAC307, MAC405)
    if (item.netbiosName) {
      const m = item.netbiosName.match(/MAC\s*0*([34]\d{2})/i);
      if (m) macNumber = parseInt(m[1], 10);
    }

    // 2. Extração por Nome de Serviço mDNS (ex: MacBook Air de MAC402, MAC315)
    if (!macNumber && item.name) {
      const m = item.name.match(/MAC\s*0*([34]\d{2})/i) || item.name.match(/MACBOOK.*?([34]\d{2})/i) || item.name.match(/de\s*MAC\s*0*([34]\d{2})/i);
      if (m) macNumber = parseInt(m[1], 10);
    }

    // 3. Extração por Hostname (ex: MacBook-Air-de-MAC413, MAC318)
    if (!macNumber && item.hostname) {
      const m = item.hostname.match(/MAC\s*0*([34]\d{2})/i) || item.hostname.match(/MACBOOK.*?([34]\d{2})/i);
      if (m) macNumber = parseInt(m[1], 10);
    }

    // 4. Se for a máquina local (ou 10.153.0.143)
    if (item.isLocal || item.ip === '10.153.0.143' || item.ip === '127.0.0.1') {
      macNumber = 403;
    }

    // 5. Heurística sequencial por IP dos laboratórios caso o mDNS esteja oculto
    if (!macNumber && item.ip) {
      const last = parseInt(item.ip.split('.')[3], 10);
      if (last >= 142 && last <= 158) {
        macNumber = 400 + (last - 140); // 142 -> 402, 143 -> 403, 148 -> 408, 158 -> 418
      } else if (last >= 122 && last <= 138) {
        macNumber = 300 + (last - 120); // 122 -> 302, 124 -> 304, etc.
      } else if (last === 39) {
        macNumber = 303;
      } else if (last === 169) {
        macNumber = 310;
      }
    }

    // Valida se o Mac pertence às salas ativas (402..418 ou 302..318)
    const isValidMac = macNumber && ((macNumber >= 402 && macNumber <= 418) || (macNumber >= 302 && macNumber <= 318));

    if (isValidMac) {
      const deviceId = `mac${macNumber}`;
      seenIds.add(deviceId);

      const hasSsh = item.openPorts?.some(p => p.port === 22 || (typeof p === 'number' && p === 22)) ? 1 : 0;
      const isLocal = (item.isLocal || deviceId === 'mac403' || item.ip === '10.153.0.143') ? 1 : 0;

      const payload = {
        id: deviceId,
        ip: item.ip,
        mac: item.mac || null,
        vendor: item.vendor || 'Apple',
        hostname: item.hostname || item.name || `MAC${macNumber}`,
        model: item.model || (item.txt?.model) || null,
        osxvers: item.osxvers || (item.txt?.osxvers) || null,
        status: 'online',
        ssh_open: hasSsh,
        is_local: isLocal,
        open_ports: JSON.stringify(item.openPorts || [])
      };

      updateDevice.run(payload);
    }
  }

  // Marca os demais Macs como offline se não foram vistos
  if (seenIds.size > 0) {
    const allDevs = db.prepare('SELECT id FROM devices').all();
    const markOffline = db.prepare(`UPDATE devices SET status = 'offline' WHERE id = ?`);
    for (const d of allDevs) {
      if (!seenIds.has(d.id) && d.id !== 'mac403') {
        markOffline.run(d.id);
      }
    }
  }
}

// Database helper functions
export const routinesRepo = {
  getAll: () => db.prepare('SELECT * FROM routines ORDER BY category, name').all(),
  getById: (id) => db.prepare('SELECT * FROM routines WHERE id = ?').get(id),
  create: (data) => {
    const stmt = db.prepare(`
      INSERT INTO routines (name, description, category, script, is_sudo)
      VALUES (@name, @description, @category, @script, @is_sudo)
    `);
    const info = stmt.run({
      name: data.name,
      description: data.description || '',
      category: data.category || 'Geral',
      script: data.script,
      is_sudo: data.is_sudo ? 1 : 0
    });
    return routinesRepo.getById(info.lastInsertRowid);
  },
  update: (id, data) => {
    const stmt = db.prepare(`
      UPDATE routines SET
        name = @name,
        description = @description,
        category = @category,
        script = @script,
        is_sudo = @is_sudo,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = @id
    `);
    stmt.run({
      id,
      name: data.name,
      description: data.description || '',
      category: data.category || 'Geral',
      script: data.script,
      is_sudo: data.is_sudo ? 1 : 0
    });
    return routinesRepo.getById(id);
  },
  delete: (id) => db.prepare('DELETE FROM routines WHERE id = ?').run(id)
};

export const devicesRepo = {
  getAll: () => db.prepare('SELECT * FROM devices ORDER BY room, number').all(),
  getByRoom: (room) => db.prepare('SELECT * FROM devices WHERE room = ? ORDER BY row, col').all(),
  getById: (id) => db.prepare('SELECT * FROM devices WHERE id = ?').get(id),
  update: (id, data) => {
    const fields = [];
    const values = { id };
    for (const [k, v] of Object.entries(data)) {
      if (k !== 'id') {
        fields.push(`${k} = @${k}`);
        values[k] = v;
      }
    }
    if (fields.length === 0) return devicesRepo.getById(id);
    const sql = `UPDATE devices SET ${fields.join(', ')} WHERE id = @id`;
    db.prepare(sql).run(values);
    return devicesRepo.getById(id);
  },
  updateStatus: (id, status) => {
    db.prepare('UPDATE devices SET status = ? WHERE id = ?').run(status, id);
  }
};

export const logsRepo = {
  getAll: (limit = 100) => db.prepare('SELECT * FROM execution_logs ORDER BY started_at DESC LIMIT ?').all(limit),
  getByDevice: (deviceId, limit = 20) => db.prepare('SELECT * FROM execution_logs WHERE target_device_id = ? ORDER BY started_at DESC LIMIT ?').all(deviceId, limit),
  getById: (id) => db.prepare('SELECT * FROM execution_logs WHERE id = ?').get(id),
  create: (data) => {
    const stmt = db.prepare(`
      INSERT INTO execution_logs (
        batch_id, routine_id, routine_name, target_device_id, target_name, ip,
        status, script, stdout, stderr, exit_code, duration_ms, started_at
      ) VALUES (
        @batch_id, @routine_id, @routine_name, @target_device_id, @target_name, @ip,
        @status, @script, @stdout, @stderr, @exit_code, @duration_ms, CURRENT_TIMESTAMP
      )
    `);
    const info = stmt.run({
      batch_id: data.batch_id || null,
      routine_id: data.routine_id || null,
      routine_name: data.routine_name || 'Script Manual',
      target_device_id: data.target_device_id || null,
      target_name: data.target_name || null,
      ip: data.ip || null,
      status: data.status || 'running',
      script: data.script || '',
      stdout: data.stdout || '',
      stderr: data.stderr || '',
      exit_code: data.exit_code ?? null,
      duration_ms: data.duration_ms ?? null
    });
    return info.lastInsertRowid;
  },
  update: (id, data) => {
    const fields = [];
    const values = { id };
    for (const [k, v] of Object.entries(data)) {
      if (k !== 'id') {
        fields.push(`${k} = @${k}`);
        values[k] = v;
      }
    }
    if (fields.length === 0) return logsRepo.getById(id);
    fields.push('finished_at = CURRENT_TIMESTAMP');
    const sql = `UPDATE execution_logs SET ${fields.join(', ')} WHERE id = @id`;
    db.prepare(sql).run(values);
    return logsRepo.getById(id);
  },
  clear: () => db.prepare('DELETE FROM execution_logs').run()
};

export default db;
