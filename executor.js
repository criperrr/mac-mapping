import { Client } from 'ssh2';
import { exec } from 'child_process';
import EventEmitter from 'events';
import { logsRepo, devicesRepo, routinesRepo } from './db.js';

export class RoutineExecutor extends EventEmitter {
  constructor() {
    super();
  }

  /**
   * Executa um script em uma máquina local
   */
  async executeLocal(script, options = {}) {
    const startTime = Date.now();
    return new Promise((resolve) => {
      const timeoutMs = options.timeout || 60000;
      let isTimedOut = false;

      const timer = setTimeout(() => {
        isTimedOut = true;
      }, timeoutMs);

      exec(script, { timeout: timeoutMs, shell: '/bin/zsh', maxBuffer: 1024 * 1024 * 5 }, (error, stdout, stderr) => {
        clearTimeout(timer);
        const durationMs = Date.now() - startTime;
        const exitCode = error ? (error.code ?? 1) : 0;
        const status = isTimedOut ? 'timeout' : (exitCode === 0 ? 'success' : 'failed');

        resolve({
          status,
          stdout: stdout || '',
          stderr: (stderr || '') + (isTimedOut ? '\n[Tempo limite de execução atingido]' : ''),
          exitCode,
          durationMs
        });
      });
    });
  }

  /**
   * Executa um script em um MacBook remoto via SSH
   */
  async executeRemoteSsh(device, script, options = {}) {
    const startTime = Date.now();
    const host = device.ip;
    const username = options.username || device.ssh_user || `mac${device.number}`;
    const password = options.password || device.ssh_pass || 'ctibauru';
    const port = options.port || 22;
    const timeoutMs = options.timeout || 60000;

    if (!host) {
      return {
        status: 'failed',
        stdout: '',
        stderr: 'Endereço IP não configurado para este MacBook.',
        exitCode: 1,
        durationMs: 0
      };
    }

    return new Promise((resolve) => {
      const conn = new Client();
      let stdout = '';
      let stderr = '';
      let isResolved = false;

      const timer = setTimeout(() => {
        if (!isResolved) {
          isResolved = true;
          try { conn.end(); } catch (e) {}
          resolve({
            status: 'timeout',
            stdout,
            stderr: stderr + '\n[Tempo limite de conexão ou execução SSH atingido]',
            exitCode: 124,
            durationMs: Date.now() - startTime
          });
        }
      }, timeoutMs);

      conn.on('ready', () => {
        // Se a rotina precisar de sudo, prepara wrapper com sudo não interativo
        let commandToRun = script;
        if (options.is_sudo && !script.includes('sudo -S')) {
          commandToRun = `echo "${password}" | sudo -S bash -c ${JSON.stringify(script)}`;
        }

        conn.exec(commandToRun, { pty: false }, (err, stream) => {
          if (err) {
            clearTimeout(timer);
            if (!isResolved) {
              isResolved = true;
              conn.end();
              resolve({
                status: 'failed',
                stdout,
                stderr: `Erro ao iniciar execução SSH: ${err.message}`,
                exitCode: 1,
                durationMs: Date.now() - startTime
              });
            }
            return;
          }

          stream.on('close', (code, signal) => {
            clearTimeout(timer);
            if (!isResolved) {
              isResolved = true;
              conn.end();
              const exitCode = code ?? 0;
              resolve({
                status: exitCode === 0 ? 'success' : 'failed',
                stdout,
                stderr,
                exitCode,
                durationMs: Date.now() - startTime
              });
            }
          });

          stream.on('data', (data) => {
            const chunk = data.toString('utf8');
            stdout += chunk;
            this.emit('stream', { deviceId: device.id, type: 'stdout', chunk });
          });

          stream.stderr.on('data', (data) => {
            const chunk = data.toString('utf8');
            stderr += chunk;
            this.emit('stream', { deviceId: device.id, type: 'stderr', chunk });
          });
        });
      });

      conn.on('error', (err) => {
        clearTimeout(timer);
        if (!isResolved) {
          isResolved = true;
          resolve({
            status: 'failed',
            stdout,
            stderr: `Falha na conexão SSH (${username}@${host}): ${err.message}`,
            exitCode: 1,
            durationMs: Date.now() - startTime
          });
        }
      });

      conn.connect({
        host,
        port,
        username,
        password,
        readyTimeout: 10000,
        algorithms: {
          serverHostKey: ['ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-ed25519', 'rsa-sha2-256', 'rsa-sha2-512']
        }
      });
    });
  }

  /**
   * Executa uma rotina ou script em um único MacBook (Local ou Remoto)
   */
  async executeOnDevice(deviceId, scriptOrRoutineId, customOptions = {}) {
    const device = devicesRepo.getById(deviceId);
    if (!device) {
      throw new Error(`MacBook com ID "${deviceId}" não encontrado no banco.`);
    }

    let script = '';
    let routineName = 'Script Manual';
    let routineId = null;
    let isSudo = false;

    if (typeof scriptOrRoutineId === 'number' || (!isNaN(scriptOrRoutineId) && typeof scriptOrRoutineId === 'string' && Number(scriptOrRoutineId) > 0)) {
      const routine = routinesRepo.getById(Number(scriptOrRoutineId));
      if (!routine) throw new Error(`Rotina com ID ${scriptOrRoutineId} não encontrada.`);
      routineId = routine.id;
      routineName = routine.name;
      script = routine.script;
      isSudo = !!routine.is_sudo;
    } else {
      script = customOptions.script || scriptOrRoutineId;
      routineName = customOptions.name || 'Script Shell Ad-hoc';
      isSudo = !!customOptions.is_sudo;
    }

    // Cria registro de log no banco
    const logId = logsRepo.create({
      batch_id: customOptions.batchId || null,
      routine_id: routineId,
      routine_name: routineName,
      target_device_id: device.id,
      target_name: device.mac_id || `MAC${device.number}`,
      ip: device.ip,
      status: 'running',
      script
    });

    this.emit('device_start', { logId, deviceId: device.id, routineName });

    let result;
    if (device.is_local) {
      result = await this.executeLocal(script, {
        timeout: customOptions.timeout || 60000,
        is_sudo: isSudo
      });
    } else {
      result = await this.executeRemoteSsh(device, script, {
        timeout: customOptions.timeout || 60000,
        is_sudo: isSudo,
        username: customOptions.username || device.ssh_user,
        password: customOptions.password || device.ssh_pass
      });
    }

    // Atualiza log no banco
    logsRepo.update(logId, {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      exit_code: result.exitCode,
      duration_ms: result.durationMs
    });

    this.emit('device_finish', {
      logId,
      deviceId: device.id,
      routineName,
      ...result
    });

    return {
      logId,
      deviceId: device.id,
      macId: device.mac_id,
      ip: device.ip,
      routineName,
      ...result
    };
  }

  /**
   * Executa em lote para múltiplos dispositivos (ou sala inteira)
   */
  async executeBatch(deviceIds, scriptOrRoutineId, options = {}) {
    const batchId = `batch_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const results = [];
    const concurrency = options.concurrency || 5;

    this.emit('batch_start', { batchId, total: deviceIds.length });

    // Pool de execução com concorrência controlada
    const queue = [...deviceIds];
    const executing = [];

    const worker = async () => {
      while (queue.length > 0) {
        const deviceId = queue.shift();
        try {
          const res = await this.executeOnDevice(deviceId, scriptOrRoutineId, {
            ...options,
            batchId
          });
          results.push(res);
        } catch (err) {
          results.push({
            deviceId,
            status: 'failed',
            stderr: err.message,
            exitCode: 1,
            durationMs: 0
          });
        }
      }
    };

    for (let i = 0; i < Math.min(concurrency, deviceIds.length); i++) {
      executing.push(worker());
    }

    await Promise.all(executing);

    this.emit('batch_finish', { batchId, results, total: deviceIds.length });
    return { batchId, results };
  }
}

export const executor = new RoutineExecutor();
export default executor;
