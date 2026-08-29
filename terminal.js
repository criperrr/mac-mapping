import pty from 'node-pty';
import { Client } from 'ssh2';
import os from 'os';
import { exec } from 'child_process';
import { devicesRepo } from './db.js';

const MAC403_USER = 'mac403';
const MAC403_HOME = '/Users/mac403';

export function setupTerminalWebSocket(wss) {
  wss.on('connection', (ws, req) => {
    let ptyProcess = null;
    let sshClient = null;
    let sshStream = null;

    ws.on('message', (message) => {
      try {
        const msg = JSON.parse(message.toString());

        // =========================================================
        // 1. Inicializar Sessão de Terminal
        // =========================================================
        if (msg.type === 'init') {
          const cols = parseInt(msg.cols, 10) || 80;
          const rows = parseInt(msg.rows, 10) || 24;

          // ---------------------------------------------------
          // Modo LOCAL: shell nativo (como mac403, não como root)
          // ---------------------------------------------------
          if (msg.mode === 'local') {
            const shell = '/bin/zsh';
            const isRoot = process.getuid ? process.getuid() === 0 : false;

            // Ambiente seguro — garante que HOME e USER são do mac403
            const customEnv = {
              ...process.env,
              HOME: MAC403_HOME,
              USER: MAC403_USER,
              LOGNAME: MAC403_USER,
              TERM: 'xterm-256color',
              COLORTERM: 'truecolor',
              LANG: process.env.LANG || 'pt_BR.UTF-8',
              LC_ALL: process.env.LC_ALL || 'pt_BR.UTF-8',
              // Remove SUDO_ vars para não poluir o ambiente
              SUDO_USER: undefined,
              SUDO_COMMAND: undefined,
              SUDO_GID: undefined,
              SUDO_UID: undefined
            };

            // Filtra undefined
            Object.keys(customEnv).forEach(k => customEnv[k] === undefined && delete customEnv[k]);

            try {
              if (ptyProcess) { try { ptyProcess.kill(); } catch (e) {} }

              // Se rodando como root, usa `su` para entrar como mac403
              // Isso garante que o shell é do usuário, não do root
              let spawnCmd = shell;
              let spawnArgs = ['-l'];
              if (isRoot) {
                spawnCmd = 'su';
                spawnArgs = ['-', MAC403_USER];
              }

              ptyProcess = pty.spawn(spawnCmd, spawnArgs, {
                name: 'xterm-256color',
                cols,
                rows,
                cwd: msg.cwd || MAC403_HOME,
                env: customEnv
              });

              ws.send(JSON.stringify({
                type: 'status',
                message: `Terminal local iniciado como ${MAC403_USER} em ${MAC403_HOME}`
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
              ws.send(JSON.stringify({ type: 'error', message: `Falha ao iniciar terminal: ${err.message}` }));
              ws.close();
            }
          }

          // ---------------------------------------------------
          // Modo LOCAL-SSH: ssh via shell nativo do usuário
          // Usa `ssh user@host` no shell local do mac403
          // Isso usa as chaves SSH e o known_hosts do próprio usuário
          // ---------------------------------------------------
          else if (msg.mode === 'local-ssh') {
            let host = msg.host;
            let username = msg.username;
            const port = msg.port || 22;

            if (msg.deviceId) {
              const dev = devicesRepo.getById(msg.deviceId);
              if (dev) {
                host = dev.ip || host;
                username = dev.ssh_user || username || `mac${dev.number}`;
              }
            }

            if (!host) {
              ws.send(JSON.stringify({ type: 'error', message: 'IP não informado para SSH.' }));
              return ws.close();
            }

            if (!username) username = MAC403_USER;

            const isRoot = process.getuid ? process.getuid() === 0 : false;

            ws.send(JSON.stringify({
              type: 'status',
              message: `Abrindo SSH: ${username}@${host}:${port} via shell local de ${MAC403_USER}...`
            }));

            // Ambiente do mac403
            const sshEnv = {
              ...process.env,
              HOME: MAC403_HOME,
              USER: MAC403_USER,
              LOGNAME: MAC403_USER,
              TERM: 'xterm-256color',
              COLORTERM: 'truecolor',
              LANG: process.env.LANG || 'pt_BR.UTF-8',
              LC_ALL: process.env.LC_ALL || 'pt_BR.UTF-8'
            };
            ['SUDO_USER', 'SUDO_COMMAND', 'SUDO_GID', 'SUDO_UID'].forEach(k => delete sshEnv[k]);

            try {
              if (ptyProcess) { try { ptyProcess.kill(); } catch (e) {} }

              // Constrói o comando SSH com opções que evitam prompt de known_hosts
              // mas ainda funciona com senha digitada no terminal
              const sshArgs = [
                '-o', 'StrictHostKeyChecking=accept-new',
                '-o', 'ConnectTimeout=10',
                '-o', 'ServerAliveInterval=30',
                '-p', String(port),
                `${username}@${host}`
              ];

              let spawnCmd;
              let spawnArgs;

              if (isRoot) {
                // Roda o ssh como mac403 usando su
                spawnCmd = 'su';
                spawnArgs = ['-', MAC403_USER, '-c', `ssh ${sshArgs.join(' ')}` ];
              } else {
                spawnCmd = 'ssh';
                spawnArgs = sshArgs;
              }

              ptyProcess = pty.spawn(spawnCmd, spawnArgs, {
                name: 'xterm-256color',
                cols,
                rows,
                cwd: MAC403_HOME,
                env: sshEnv
              });

              ptyProcess.onData((data) => {
                if (ws.readyState === ws.OPEN) {
                  ws.send(JSON.stringify({ type: 'data', data }));
                }
              });

              ptyProcess.onExit(({ exitCode }) => {
                if (ws.readyState === ws.OPEN) {
                  ws.send(JSON.stringify({
                    type: 'status',
                    message: `\r\n[Sessão SSH encerrada (código ${exitCode})]\r\n`
                  }));
                }
                ws.close();
              });
            } catch (err) {
              console.error('[-] Erro ao iniciar SSH local:', err);
              ws.send(JSON.stringify({ type: 'error', message: `Falha ao iniciar SSH: ${err.message}` }));
              ws.close();
            }
          }

          // ---------------------------------------------------
          // Modo SSH: conexão via biblioteca ssh2 (legado)
          // ---------------------------------------------------
          else if (msg.mode === 'ssh') {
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
              ws.send(JSON.stringify({ type: 'error', message: 'Endereço IP do host não informado.' }));
              return ws.close();
            }

            if (!username) username = 'mac';

            ws.send(JSON.stringify({
              type: 'status',
              message: `Conectando via SSH (ssh2) a ${username}@${host}:${port}...`
            }));

            sshClient = new Client();

            sshClient.on('ready', () => {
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
                  ws.send(JSON.stringify({ type: 'error', message: `Falha ao criar shell: ${err.message}` }));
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
                    ws.send(JSON.stringify({ type: 'status', message: '\r\n[Sessão SSH encerrada]\r\n' }));
                  }
                  sshClient.end();
                  ws.close();
                });
              });
            });

            sshClient.on('error', (err) => {
              if (ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ type: 'error', message: `Erro SSH (${username}@${host}): ${err.message}` }));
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

        // =========================================================
        // 2. Enviar dados / teclas
        // =========================================================
        else if (msg.type === 'data') {
          if (ptyProcess) {
            ptyProcess.write(msg.data);
          } else if (sshStream) {
            sshStream.write(msg.data);
          }
        }

        // =========================================================
        // 3. Redimensionar Terminal
        // =========================================================
        else if (msg.type === 'resize') {
          const cols = parseInt(msg.cols, 10) || 80;
          const rows = parseInt(msg.rows, 10) || 24;
          if (ptyProcess) {
            try { ptyProcess.resize(cols, rows); } catch (e) {}
          } else if (sshStream) {
            try { sshStream.setWindow(rows, cols, 0, 0); } catch (e) {}
          }
        }

        // =========================================================
        // 4. Abrir no Kitty (envia comando, retorna status)
        // =========================================================
        else if (msg.type === 'open_kitty') {
          const host = msg.host;
          const username = msg.username || MAC403_USER;
          const port = msg.port || 22;

          if (!host) {
            ws.send(JSON.stringify({ type: 'error', message: 'IP não informado para Kitty.' }));
            return;
          }

          // Tenta abrir Kitty com ssh. Usa launchctl para rodar como mac403 (não como root)
          const sshCmd = `ssh -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -p ${port} ${username}@${host}`;
          const kittyCmd = `open -a kitty --args ${sshCmd.split(' ').join(' ')} 2>/dev/null || /Applications/kitty.app/Contents/MacOS/kitty ${sshCmd} &`;

          exec(kittyCmd, { uid: 501 }, (err) => {
            if (err) {
              // Fallback: tenta abrir terminal padrão do macOS
              exec(`osascript -e 'tell application "Terminal" to do script "${sshCmd}"'`, { uid: 501 }, (err2) => {
                if (err2) {
                  ws.send(JSON.stringify({ type: 'error', message: `Não foi possível abrir terminal externo: ${err2.message}` }));
                } else {
                  ws.send(JSON.stringify({ type: 'status', message: 'Aberto no Terminal.app do macOS.' }));
                }
              });
            } else {
              ws.send(JSON.stringify({ type: 'status', message: `Kitty aberto: ${username}@${host}` }));
            }
          });
        }

      } catch (e) {
        console.error('[-] Erro ao processar mensagem WebSocket terminal:', e);
      }
    });

    ws.on('close', () => {
      if (ptyProcess) { try { ptyProcess.kill(); } catch (e) {} }
      if (sshClient) { try { sshClient.end(); } catch (e) {} }
    });
  });
}
