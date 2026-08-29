import { exec } from 'child_process';
import { promisify } from 'util';
import { parseStringPromise } from 'xml2js';
import os from 'os';
import fs from 'fs';
import path from 'path';
import EventEmitter from 'events';
import { updateDevicesFromScan, updateSingleDeviceFromScan } from './db.js';

const execAsync = promisify(exec);

export class NetworkScanner extends EventEmitter {
  constructor() {
    super();
    this.isScanning = false;
    this.lastScanResults = [];
    this.lastScanTime = null;
    this.currentStatus = 'Idle';
    this.progress = 0;
  }

  /**
   * Detecta a sub-rede ativa automaticamente no macOS
   */
  getActiveSubnet() {
    const interfaces = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(interfaces)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal && addr.netmask) {
          const ipParts = addr.address.split('.').map(Number);
          const maskParts = addr.netmask.split('.').map(Number);
          const netParts = ipParts.map((b, i) => b & maskParts[i]);

          let cidrBits = 0;
          for (const m of maskParts) {
            cidrBits += (m >>> 0).toString(2).split('1').length - 1;
          }

          return {
            interface: name,
            localIp: addr.address,
            localMac: addr.mac,
            subnet: `${netParts.join('.')}/${cidrBits}`,
          };
        }
      }
    }
    return null;
  }

  /**
   * Lê a tabela ARP do sistema
   */
  async getSystemArpTable() {
    const map = new Map();
    try {
      const { stdout } = await execAsync('arp -an');
      for (const line of stdout.split('\n')) {
        const match = line.match(/\(([.\d]+)\)\s+at\s+([0-9a-fA-F:]+)/);
        if (match) {
          const ip = match[1];
          let mac = match[2].toUpperCase();
          mac = mac.split(':').map(p => p.padStart(2, '0')).join(':');
          if (!mac.includes('FF:FF') && mac !== '(INCOMPLETE)') {
            map.set(ip, mac);
          }
        }
      }
    } catch (e) {
      console.warn('[-] Aviso ao ler tabela ARP:', e.message);
    }
    return map;
  }

  /**
   * Fase 1: Varredura ARP rápida para descobrir hosts
   */
  async fastArpScan(subnet) {
    this.currentStatus = `Varredura ARP em ${subnet}...`;
    this.progress = 10;
    this.emit('progress', { status: this.currentStatus, progress: this.progress });

    const localNet = this.getActiveSubnet();
    const systemArp = await this.getSystemArpTable();

    const command = `nmap -sn -n -T4 --host-timeout 3s ${subnet} -oX -`;
    let hosts = [];
    try {
      const { stdout } = await execAsync(command, { timeout: 60000 });
      const json = await parseStringPromise(stdout);
      hosts = json.nmaprun?.host || [];
    } catch (err) {
      console.warn('[-] Falha no ARP scan:', err.message);
    }

    // Fabricantes que sabemos não serem MacBooks nos laboratórios
    const ignoredVendors = ['dell', 'tp-link', 'd-link', 'giga-byte', 'itautec', 'biostar', 'cisco', 'hewlett', 'lenovo', 'samsung', 'acer', 'asus', 'huawei'];

    const candidateMap = new Map();

    for (const host of hosts) {
      const addrs = host.address || [];
      const ipv4 = addrs.find(a => a.$?.addrtype === 'ipv4')?.$?.addr;
      const macObj = addrs.find(a => a.$?.addrtype === 'mac');
      let mac = (macObj?.$?.addr || systemArp.get(ipv4) || null)?.toUpperCase();
      if (mac) mac = mac.split(':').map(p => p.padStart(2, '0')).join(':');
      const vendor = macObj?.$?.vendor || null;

      if (!ipv4) continue;

      const isIgnored = ignoredVendors.some(v => vendor && vendor.toLowerCase().includes(v));
      const ipLast = parseInt(ipv4.split('.')[3], 10);

      // Faixas do laboratório
      const isLabIpRange = (
        (ipLast >= 120 && ipLast <= 170) ||
        (ipLast >= 30 && ipLast <= 60) ||
        (ipv4 === localNet?.localIp)
      );

      // OUIs da Apple (prefixos de MAC conhecidos)
      const isAppleVendor = (vendor && vendor.toLowerCase().includes('apple')) ||
        (mac && /^(10:BD:3A|10:B5:88|70:AE:D5|00:03:93|00:05:02|00:0A:27|00:0A:95|00:0D:93|00:10:FA|00:11:24|14:10:9F|14:7D:DA|18:65:90|20:AB:37|28:CF:E9|28:E0:2C|34:08:BC|3C:07:54|40:6C:8F|48:60:BC|54:26:96|60:03:08|68:5B:35|70:11:24|78:4F:43|80:49:71|88:66:A5|90:27:E4|98:01:A7|A4:5E:60|AC:87:A3|B8:09:8A|BC:52:B7|C4:2C:03|CC:08:E0|D8:96:95|E0:AC:CB|E8:80:2E|F0:18:98|F8:1E:DF|FC:18:3C)/i.test(mac));

      const isPrivateMac = mac && /^[0-9A-Fa-f][26AEae]:/.test(mac);

      if (isAppleVendor || isPrivateMac || (isLabIpRange && !isIgnored) || ipv4 === localNet?.localIp) {
        candidateMap.set(ipv4, {
          ip: ipv4,
          mac: mac || null,
          vendor: isAppleVendor ? 'Apple' : (vendor || 'Desconhecido'),
          isLocal: ipv4 === localNet?.localIp
        });
      }
    }

    // Garante o host local
    if (localNet?.localIp && !candidateMap.has(localNet.localIp)) {
      candidateMap.set(localNet.localIp, {
        ip: localNet.localIp,
        mac: localNet.localMac?.toUpperCase() || null,
        vendor: 'Apple',
        isLocal: true
      });
    }

    return { appleDevices: Array.from(candidateMap.values()), totalScanned: hosts.length };
  }

  /**
   * Scan profundo de um único host — emite host_found quando termina
   */
  async deepScanHost(candidate, localNet) {
    const { ip, mac: candidateMac, vendor: candidateVendor, isLocal } = candidate;

    const ports = 'U:137,5353,T:22,5900,3283,5000,7000,548,631';
    const scripts = 'nbstat,dns-service-discovery,ssh-hostkey';
    const command = `nmap -sU -sT -p ${ports} --script "${scripts}" --script-timeout 5s -T4 --host-timeout 12s ${ip} -oX -`;

    let hostData = null;
    try {
      const { stdout } = await execAsync(command, { timeout: 25000 });
      const json = await parseStringPromise(stdout);
      const hosts = json.nmaprun?.host || [];
      if (hosts.length > 0) hostData = hosts[0];
    } catch (e) {
      // timeout ou falha — retorna dados básicos
    }

    const result = this._parseHostData(hostData, { ip, mac: candidateMac, vendor: candidateVendor, isLocal }, localNet);

    // Salva no banco imediatamente
    try {
      updateSingleDeviceFromScan(result);
    } catch (e) {
      console.warn(`[-] Erro ao salvar ${ip} no DB:`, e.message);
    }

    // Emite para o frontend em tempo real
    this.emit('host_found', result);

    return result;
  }

  /**
   * Parseia dados do nmap XML para um objeto de dispositivo
   */
  _parseHostData(host, fallback, localNet) {
    const { ip, mac: fallbackMac, vendor: fallbackVendor, isLocal } = fallback;

    if (!host) {
      return {
        ip, mac: fallbackMac, vendor: fallbackVendor || 'Apple',
        name: null, hostname: null, netbiosName: null, model: null,
        osxvers: null, uuid: null, ipv6: null, txt: {}, openPorts: [],
        sshHostKey: null, isLocal: !!isLocal
      };
    }

    const addrs = host.address || [];
    const macObj = addrs.find(a => a.$?.addrtype === 'mac');
    let mac = (macObj?.$?.addr || fallbackMac || null)?.toUpperCase();
    if (mac) mac = mac.split(':').map(p => p.padStart(2, '0')).join(':');
    const vendor = macObj?.$?.vendor || fallbackVendor || 'Apple';

    // NetBIOS
    const hs = host.hostscript?.[0]?.script || [];
    const nbstatScript = hs.find(s => s.$?.id === 'nbstat');
    const nbstatOutput = nbstatScript?.$?.output || '';
    const nbMatch = nbstatOutput.match(/NetBIOS name:\s*([A-Za-z0-9_-]+)/i);
    const netbiosName = nbMatch ? nbMatch[1] : null;

    // SSH host key
    const sshKeyScript = hs.find(s => s.$?.id === 'ssh-hostkey');
    const sshHostKey = sshKeyScript?.$?.output?.trim() || null;

    let mdnsName = null, mdnsHost = null, ipv6 = null;
    const txt = {};
    const openPorts = [];

    const portsList = host.ports?.[0]?.port || [];
    for (const p of portsList) {
      const portId = parseInt(p.$?.portid, 10);
      const proto = p.$?.protocol;
      const state = p.state?.[0]?.$?.state;
      const service = p.service?.[0]?.$?.name || null;

      if (state === 'open') {
        openPorts.push({ port: portId, protocol: proto, service });
      }

      const scriptsList = p.script || [];
      for (const s of scriptsList) {
        if (s.$?.id === 'dns-service-discovery') {
          const tables = s.table || [];
          for (const t of tables) {
            const elems = t.elem || [];
            for (const el of elems) {
              if (el.$?.key === 'name' && !mdnsName) mdnsName = el._;
              if (el.$?.key === 'hostname' && !mdnsHost) mdnsHost = el._;
              if (el.$?.key === 'ipv6' && !ipv6) ipv6 = el._;
            }
            const subTables = t.table || [];
            for (const st of subTables) {
              if (st.$?.key === 'TXT') {
                const txtElems = st.elem || [];
                for (const item of txtElems) {
                  const str = typeof item === 'string' ? item : item?._ || '';
                  if (str.includes('=')) {
                    const [k, ...v] = str.split('=');
                    txt[k] = v.join('=');
                  }
                }
              }
            }
          }
        }
      }
    }

    // hostname local fallback
    let finalHostname = mdnsHost || netbiosName || null;
    if (isLocal && !finalHostname) finalHostname = os.hostname();

    return {
      ip,
      mac,
      vendor,
      name: mdnsName || (isLocal ? `MacBook Air de ${os.hostname().split('.')[0]}` : null),
      hostname: finalHostname,
      netbiosName,
      model: txt.model || null,
      osxvers: txt.osxvers || null,
      uuid: txt.uuid || null,
      ipv6: ipv6 || null,
      txt,
      openPorts,
      sshHostKey,
      isLocal: !!isLocal
    };
  }

  /**
   * Executa a varredura completa — paralela por host
   */
  async runScan(customSubnet = null) {
    if (this.isScanning) {
      throw new Error('Uma varredura já está em andamento');
    }

    this.isScanning = true;
    this.progress = 5;
    this.currentStatus = 'Iniciando varredura...';
    this.emit('start', { subnet: customSubnet });

    try {
      const localNet = this.getActiveSubnet();
      const targetSubnet = customSubnet || localNet?.subnet || '10.153.0.0/24';

      const { appleDevices, totalScanned } = await this.fastArpScan(targetSubnet);

      this.emit('arp_done', { count: appleDevices.length, total: totalScanned });
      this.currentStatus = `Scan profundo em ${appleDevices.length} hosts candidatos (paralelo)...`;
      this.progress = 30;
      this.emit('progress', { status: this.currentStatus, progress: this.progress });

      let completed = 0;
      const total = appleDevices.length;

      // Scan paralelo — cada host emite host_found ao terminar
      const results = await Promise.allSettled(
        appleDevices.map(candidate =>
          this.deepScanHost(candidate, localNet).then(result => {
            completed++;
            const pct = Math.round(30 + (completed / total) * 65);
            this.progress = pct;
            this.currentStatus = `Mapeando ${completed}/${total}: ${result.hostname || result.ip}`;
            this.emit('progress', { status: this.currentStatus, progress: pct });
            return result;
          })
        )
      );

      const finalResults = results
        .filter(r => r.status === 'fulfilled')
        .map(r => r.value)
        .sort((a, b) => {
          const ap = a.ip.split('.').map(Number);
          const bp = b.ip.split('.').map(Number);
          for (let i = 0; i < 4; i++) if (ap[i] !== bp[i]) return ap[i] - bp[i];
          return 0;
        });

      // Salva JSON final
      const outputFile = path.resolve('mac-devices.json');
      fs.writeFileSync(outputFile, JSON.stringify(finalResults, null, 2));
      updateDevicesFromScan(finalResults);

      this.lastScanResults = finalResults;
      this.lastScanTime = new Date();
      this.progress = 100;
      this.currentStatus = `Varredura concluída: ${finalResults.length} dispositivos mapeados.`;
      this.emit('done', { results: finalResults, totalScanned });

      return {
        subnet: targetSubnet,
        totalHostsScanned: totalScanned,
        appleCount: finalResults.length,
        devices: finalResults
      };
    } catch (err) {
      this.currentStatus = `Erro: ${err.message}`;
      this.emit('error', err);
      throw err;
    } finally {
      this.isScanning = false;
    }
  }

  getStatus() {
    return {
      isScanning: this.isScanning,
      currentStatus: this.currentStatus,
      progress: this.progress,
      lastScanTime: this.lastScanTime,
      totalFound: this.lastScanResults.length
    };
  }
}

export const scanner = new NetworkScanner();
export default scanner;
