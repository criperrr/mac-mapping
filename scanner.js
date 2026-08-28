import { exec } from 'child_process';
import { promisify } from 'util';
import { parseStringPromise } from 'xml2js';
import os from 'os';
import fs from 'fs';
import path from 'path';
import EventEmitter from 'events';
import { updateDevicesFromScan } from './db.js';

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
   * Lê a tabela ARP do sistema (arp -an) para enriquecer a lista de IPs e MACs
   */
  async getSystemArpTable() {
    const map = new Map();
    try {
      const { stdout } = await execAsync('arp -an');
      const lines = stdout.split('\n');
      for (const line of lines) {
        const match = line.match(/\(([\d.]+)\)\s+at\s+([0-9a-fA-F:]+)/);
        if (match) {
          const ip = match[1];
          let mac = match[2].toUpperCase();
          // Pad single digits if necessary (e.g. 10:bd:3a:5e:2:b6 -> 10:BD:3A:5E:02:B6)
          mac = mac.split(':').map(p => p.padStart(2, '0')).join(':');
          if (mac !== '(INCOMPLETE)' && !mac.includes('FF:FF:FF:FF:FF:FF')) {
            map.set(ip, mac);
          }
        }
      }
    } catch (e) {
      console.warn('[-] Aviso ao ler tabela ARP do sistema:', e.message);
    }
    return map;
  }

  /**
   * Fase 1: Varredura rápida ARP e filtragem inteligente de candidatos a Mac
   */
  async fastArpScan(subnet) {
    this.currentStatus = `Varredura rápida ARP em ${subnet}...`;
    this.progress = 15;
    this.emit('progress', { status: this.currentStatus, progress: this.progress });

    const localNet = this.getActiveSubnet();
    const systemArp = await this.getSystemArpTable();

    const command = `nmap -sn -n -T4 ${subnet} -oX -`;
    let hosts = [];
    try {
      const { stdout } = await execAsync(command);
      const json = await parseStringPromise(stdout);
      hosts = json.nmaprun?.host || [];
    } catch (err) {
      console.warn('[-] Falha no scan ARP do nmap, usando tabela ARP local:', err.message);
    }

    // Fabricantes que sabemos não serem MacBooks nos laboratórios
    const ignoredVendors = ['dell', 'tp-link', 'd-link', 'giga-byte', 'itautec', 'biostar', 'intel', 'cisco'];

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
      const isLabIpRange = (ipLast >= 120 && ipLast <= 170) || (ipLast >= 30 && ipLast <= 50) || (ipv4 === localNet?.localIp);

      const isAppleVendor = (vendor && vendor.toLowerCase().includes('apple')) ||
        (mac && /^(10:BD:3A|10:B5:88|70:AE:D5|00:03:93|00:05:02|00:0A:27|00:0A:95|00:0D:93|00:10:FA|00:11:24|14:10:9F|14:7D:DA|18:65:90|20:AB:37|28:CF:E9|28:E0:2C|34:08:BC|3C:07:54|40:6C:8F|48:60:BC|54:26:96|60:03:08|68:5B:35|70:11:24|78:4F:43|80:49:71|88:66:A5|90:27:E4|98:01:A7|A4:5E:60|AC:87:A3|B8:09:8A|BC:52:B7|C4:2C:03|CC:08:E0|D8:96:95|E0:AC:CB|E8:80:2E|F0:18:98|F8:1E:DF|FC:18:3C)/i.test(mac));

      // Endereço Wi-Fi Privado do macOS (bit local no 2º dígito hexadecimal: 2, 6, A, E)
      const isPrivateMac = mac && /^[0-9A-Fa-f][26AEae]:/.test(mac);

      if (isAppleVendor || isPrivateMac || (isLabIpRange && !isIgnored) || ipv4 === localNet?.localIp) {
        candidateMap.set(ipv4, {
          ip: ipv4,
          mac: mac || null,
          vendor: isAppleVendor ? 'Apple' : (vendor || 'Apple (Compatível)'),
          isLocal: ipv4 === localNet?.localIp
        });
      }
    }

    // Garante que o host local esteja presente
    if (localNet?.localIp && !candidateMap.has(localNet.localIp)) {
      candidateMap.set(localNet.localIp, {
        ip: localNet.localIp,
        mac: localNet.localMac ? localNet.localMac.toUpperCase() : null,
        vendor: 'Apple',
        isLocal: true
      });
    }

    const candidateList = Array.from(candidateMap.values());
    return { appleDevices: candidateList, totalScanned: hosts.length };
  }

  /**
   * Fase 2: Varredura profunda com scripts nmap (nbstat, dns-service-discovery)
   */
  async deepMacScan(appleDevices, localNet) {
    this.currentStatus = `Varrendo NetBIOS, mDNS e serviços em ${appleDevices.length} hosts candidatos...`;
    this.progress = 50;
    this.emit('progress', { status: this.currentStatus, progress: this.progress });

    const macMap = new Map(appleDevices.map(d => [d.ip, d]));

    // Inclui a máquina local com dados do sistema
    if (localNet) {
      if (!macMap.has(localNet.localIp)) {
        appleDevices.push({
          ip: localNet.localIp,
          mac: localNet.localMac ? localNet.localMac.toUpperCase() : null,
          vendor: 'Apple',
          isLocal: true,
        });
        macMap.set(localNet.localIp, appleDevices[appleDevices.length - 1]);
      } else {
        const item = macMap.get(localNet.localIp);
        if (!item.mac && localNet.localMac) item.mac = localNet.localMac.toUpperCase();
        item.isLocal = true;
      }
    }

    const ipsToScan = appleDevices.map(d => d.ip).filter(Boolean);
    if (ipsToScan.length === 0) return [];

    const ports = 'U:137,5353,T:22,5900,3283,5000,7000';
    const scripts = 'nbstat,dns-service-discovery';
    const command = `nmap -sU -sT -p ${ports} --script "${scripts}" ${ipsToScan.join(' ')} --host-timeout 8s -oX -`;

    let hosts = [];
    try {
      const { stdout } = await execAsync(command);
      const json = await parseStringPromise(stdout);
      hosts = json.nmaprun?.host || [];
    } catch (e) {
      console.error('[-] Erro no nmap deep scan:', e.message);
    }

    const hostResultsMap = new Map();

    for (const host of hosts) {
      const addrs = host.address || [];
      const ip = addrs.find(a => a.$?.addrtype === 'ipv4')?.$?.addr;
      const macObj = addrs.find(a => a.$?.addrtype === 'mac');
      const existing = macMap.get(ip);

      let mac = (macObj?.$?.addr || existing?.mac || null)?.toUpperCase();
      if (mac) mac = mac.split(':').map(p => p.padStart(2, '0')).join(':');
      const vendor = macObj?.$?.vendor || existing?.vendor || 'Apple';

      // 1. Parse NetBIOS (nbstat de hostscript)
      const hs = host.hostscript?.[0]?.script || [];
      const nbstatScript = hs.find(s => s.$?.id === 'nbstat');
      const nbstatOutput = nbstatScript?.$?.output || '';
      const nbMatch = nbstatOutput.match(/NetBIOS name:\s*([A-Za-z0-9_-]+)/i);
      const netbiosName = nbMatch ? nbMatch[1] : null;

      let mdnsName = null;
      let mdnsHost = null;
      let ipv6 = null;
      const txt = {};
      const openPorts = [];

      // 2. Parse portas e scripts dns-service-discovery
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

      hostResultsMap.set(ip, {
        ip,
        mac,
        vendor,
        name: mdnsName || null,
        hostname: mdnsHost || netbiosName || null,
        netbiosName,
        model: txt.model || null,
        osxvers: txt.osxvers || null,
        uuid: txt.uuid || null,
        ipv6: ipv6 || null,
        txt,
        openPorts,
        isLocal: !!existing?.isLocal,
      });
    }

    // Consolida todos os candidatos com dados do scan ou existentes
    const results = [];
    for (const dev of appleDevices) {
      const scanned = hostResultsMap.get(dev.ip);
      if (scanned) {
        results.push(scanned);
      } else {
        results.push({
          ip: dev.ip,
          mac: dev.mac,
          vendor: dev.vendor || 'Apple',
          name: null,
          hostname: null,
          netbiosName: null,
          model: null,
          osxvers: null,
          uuid: null,
          ipv6: null,
          txt: {},
          openPorts: [],
          isLocal: !!dev.isLocal
        });
      }
    }

    // Configura metadados da máquina local caso seja este Mac
    if (localNet?.localIp) {
      const localItem = results.find(r => r.ip === localNet.localIp || r.isLocal);
      if (localItem) {
        localItem.isLocal = true;
        if (!localItem.hostname) localItem.hostname = os.hostname();
        if (!localItem.name) localItem.name = `MacBook Air de ${os.hostname().split('.')[0]}`;
        if (!localItem.mac && localNet.localMac) localItem.mac = localNet.localMac.toUpperCase();
      }
    }

    // Ordenar numericamente por IP
    results.sort((a, b) => {
      const aParts = a.ip.split('.').map(Number);
      const bParts = b.ip.split('.').map(Number);
      for (let i = 0; i < 4; i++) {
        if (aParts[i] !== bParts[i]) return aParts[i] - bParts[i];
      }
      return 0;
    });

    return results;
  }

  /**
   * Executa a varredura completa da rede e atualiza base de dados
   */
  async runScan(customSubnet = null) {
    if (this.isScanning) {
      throw new Error('Uma varredura já está em andamento');
    }

    this.isScanning = true;
    this.progress = 5;
    this.currentStatus = 'Iniciando varredura rápida...';
    this.emit('start', { subnet: customSubnet });

    try {
      const localNet = this.getActiveSubnet();
      const targetSubnet = customSubnet || localNet?.subnet || '10.153.0.0/24';

      const { appleDevices, totalScanned } = await this.fastArpScan(targetSubnet);
      this.emit('arp_done', { count: appleDevices.length, total: totalScanned });

      const results = await this.deepMacScan(appleDevices, localNet);

      // Salva em JSON e atualiza DB
      const outputFile = path.resolve('mac-devices.json');
      fs.writeFileSync(outputFile, JSON.stringify(results, null, 2));
      updateDevicesFromScan(results);

      this.lastScanResults = results;
      this.lastScanTime = new Date();
      this.progress = 100;
      this.currentStatus = `Varredura concluída: ${results.length} dispositivos mapeados.`;
      this.emit('done', { results, totalScanned });

      return {
        subnet: targetSubnet,
        totalHostsScanned: totalScanned,
        appleCount: results.length,
        devices: results
      };
    } catch (err) {
      this.currentStatus = `Erro na varredura: ${err.message}`;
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

