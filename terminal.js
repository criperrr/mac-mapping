import pty from 'node-pty';
import { Client } from 'ssh2';
import os from 'os';
import { devicesRepo } from './db.js';

export function setupTerminalWebSocket(wss) {
  wss.on('connection', (ws, req) => {
    let ptyProcess = null;
    let sshClient = null;
    let sshStream = null;
    let isConnected = false;

    ws.on('message', (message) => {
      try {
        const msg = JSON.parse(message.toString());

        // 1. Inicializar Sessão de Terminal
        if (msg.type === 'init') {
          const cols = parseInt(msg.cols, 10) || 80;
          const rows = parseInt(msg.rows, 10) || 24;

          if (msg.mode === 'local') {
            // Sessão de Terminal Local no macOS (mac403 / MacBook do usuário)
            const homeDir = os.homedir() || '/Users/mac403';
            const shell = process.env.SHELL || (os.platform() === 'darwin' ? '/bin/zsh' : '/bin/bash');
            const username = os.userInfo().username || 'mac403';
            const hostname = os.hostname();

            const customEnv = {
              ...process.env,
              HOME: homeDir,
              USER: username,
              LOGNAME: username,
              TERM: 'xterm-256color',
              COLORTERM: 'truecolor',
              LANG: process.env.LANG || 'pt_BR.UTF-8',
              LC_ALL: process.env.LC_ALL || 'pt_BR.UTF-8'
            };

            try {
              if (ptyProcess) {
                try { ptyProcess.kill(); } catch (e) {}
              }

              ptyProcess = pty.spawn(shell, ['-l'], {
                name: 'xterm-256color',
                cols,
                rows,
                cwd: msg.cwd || homeDir,
                env: customEnv
              });

              isConnected = true;
              ws.send(JSON.stringify({
                type: 'status',
                message: `Terminal local iniciado (${shell}) em ${homeDir} como ${username}@${hostname}`
              }));

              ptyProcess.onData((data) => {
                if (ws.readyState === ws.OPEN) {
                  ws.send(JSON.stringify({ type: 'data', data }));
                }
              });

              ptyProcess.onExit(({ exitCode }) => {
                if (ws.readyState === ws.OPEN) {
                  ws.send(JSON.stringify({
                    type: 'status',
                    message: `\r\n[Sessão local finalizada com código ${exitCode}]\r\n`
                  }));
                }
                ws.close();
              });
            } catch (err) {
              console.error('[-] Erro ao iniciar terminal local:', err);
              ws.send(JSON.stringify({
                type: 'error',
                message: `Falha ao iniciar terminal local: ${err.message}`
              }));
              ws.close();
            }
          } else if (msg.mode === 'ssh') {
            // Sessão Remota via SSH
            let host = msg.host;
            let username = msg.username;
            let password = msg.password || 'ctibauru';
            const port = msg.port || 22;

            if (msg.deviceId) {
              const dev = devicesRepo.getById(msg.deviceId);
              if (dev) {
                host = dev.ip || host;
                username = dev.ssh_user || username || `mac${dev.number}`;
                password = dev.ssh_pass || password;
              }
            }

            if (!host) {
              ws.send(JSON.stringify({
                type: 'error',
                message: 'Endereço IP do host não informado.'
              }));
              return ws.close();
            }

            if (!username) {
              username = 'mac';
            }

            ws.send(JSON.stringify({
              type: 'status',
              message: `Conectando via SSH a ${username}@${host}:${port}...`
            }));

            sshClient = new Client();

            sshClient.on('ready', () => {
              isConnected = true;
              ws.send(JSON.stringify({
                type: 'status',
                message: `\r\n[Conexão SSH estabelecida com ${username}@${host}]\r\n\r\n`
              }));

              sshClient.shell({
                term: 'xterm-256color',
                cols,
                rows,
                env: { TERM: 'xterm-256color', COLORTERM: 'truecolor' }
              }, (err, stream) => {
                if (err) {
                  ws.send(JSON.stringify({
                    type: 'error',
                    message: `Falha ao criar shell interativo: ${err.message}`
                  }));
                  return ws.close();
                }

                sshStream = stream;

                stream.on('data', (data) => {
                  if (ws.readyState === ws.OPEN) {
                    ws.send(JSON.stringify({ type: 'data', data: data.toString('utf8') }));
                  }
                });

                stream.on('close', () => {
                  if (ws.readyState === ws.OPEN) {
                    ws.send(JSON.stringify({
                      type: 'status',
                      message: '\r\n[Sessão SSH encerrada pelo host remoto]\r\n'
                    }));
                  }
                  sshClient.end();
                  ws.close();
                });
              });
            });

            sshClient.on('error', (err) => {
              if (ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({
                  type: 'error',
                  message: `Erro SSH (${username}@${host}): ${err.message}`
                }));
              }
              ws.close();
            });

            sshClient.connect({
              host,
              port,
              username,
              password,
              readyTimeout: 10000,
              algorithms: {
                serverHostKey: ['ssh-rsa', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-ed25519', 'rsa-sha2-256', 'rsa-sha2-512']
              }
            });
          }
        }

        // 2. Enviar comandos / teclas digitadas
        else if (msg.type === 'data') {
          if (ptyProcess) {
            ptyProcess.write(msg.data);
          } else if (sshStream) {
            sshStream.write(msg.data);
          }
        }

        // 3. Redimensionar Terminal
        else if (msg.type === 'resize') {
          const cols = parseInt(msg.cols, 10) || 80;
          const rows = parseInt(msg.rows, 10) || 24;
          if (ptyProcess) {
            try { ptyProcess.resize(cols, rows); } catch (e) {}
          } else if (sshStream) {
            try { sshStream.setWindow(rows, cols, 0, 0); } catch (e) {}
          }
        }
      } catch (e) {
        console.error('[-] Erro ao processar mensagem do WebSocket terminal:', e);
      }
    });

    ws.on('close', () => {
      if (ptyProcess) {
        try { ptyProcess.kill(); } catch (e) {}
      }
      if (sshClient) {
        try { sshClient.end(); } catch (e) {}
      }
    });
  });
}
