const express = require('express');
const { exec, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { promisify } = require('util');

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const app = express();
const PORT = 3456;
const CONFIG_PATH = path.join(__dirname, 'config.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- Helpers ---

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
  } catch {
    return { externalInterface: null, internalInterface: null, internalRanges: [], routeStatus: 'cleared' };
  }
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

function cidrToMask(cidr) {
  const bits = parseInt(cidr, 10);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return [
    (mask >>> 24) & 0xff,
    (mask >>> 16) & 0xff,
    (mask >>> 8) & 0xff,
    mask & 0xff,
  ].join('.');
}

function normalizeNamespace(ns) {
  if (!ns) return '';
  let s = String(ns).trim().toLowerCase();
  // Strip protocol/path if user pasted a URL
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!s) return '';
  // NRPT subdomain match requires leading dot
  if (!s.startsWith('.')) s = '.' + s;
  return s;
}

function parseCIDR(range) {
  const [ip, cidr] = range.split('/');
  return { destination: ip, mask: cidrToMask(cidr || '32') };
}

function runRoute(cmd) {
  return new Promise((resolve) => {
    exec(cmd, { encoding: 'buffer' }, (err, stdout, stderr) => {
      // route command outputs in system locale encoding (Big5/CP950 on zh-TW)
      // Combine stdout+stderr, try to decode
      const out = Buffer.concat([stdout || Buffer.alloc(0), stderr || Buffer.alloc(0)]);
      let text = '';
      try { text = out.toString('utf-8'); } catch { text = out.toString(); }
      // route returns exit code 0 on success; treat any output as info
      if (err && err.code) {
        resolve({ ok: false, output: text.trim() || err.message });
      } else {
        resolve({ ok: true, output: text.trim() });
      }
    });
  });
}

async function runPowerShell(script) {
  const tmpFile = path.join(os.tmpdir(), 'myroute_' + Date.now() + '.ps1');
  fs.writeFileSync(tmpFile, script, 'utf-8');
  try {
    const { stdout } = await execFileAsync('powershell', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpFile
    ], { encoding: 'utf-8' });
    return stdout;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

async function getInterfaces() {
  const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -or $_.IPv4Address -ne $null } | ForEach-Object {
  $alias = $_.InterfaceAlias
  $idx = $_.InterfaceIndex
  $ip = ($_.IPv4Address | Select-Object -First 1).IPAddress
  $gw = ($_.IPv4DefaultGateway | Select-Object -First 1).NextHop
  Write-Output "$idx|$alias|$ip|$gw"
}
`;
  const stdout = await runPowerShell(psScript);
  const interfaces = [];
  for (const line of stdout.trim().split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('|').map(s => s.trim());
    if (parts.length < 3) continue;
    const [index, name, ip, gateway] = parts;
    if (name && ip) {
      interfaces.push({
        index: parseInt(index, 10),
        name,
        ip: ip || '',
        gateway: gateway || '',
      });
    }
  }
  return interfaces;
}

// --- API Routes ---

// Get network interfaces
app.get('/api/interfaces', async (req, res) => {
  try {
    const interfaces = await getInterfaces();
    res.json(interfaces);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get current config
app.get('/api/config', (req, res) => {
  res.json(loadConfig());
});

// Save config
app.post('/api/config', (req, res) => {
  const config = req.body;
  saveConfig(config);
  res.json({ ok: true });
});

// Apply routes
app.post('/api/apply', async (req, res) => {
  try {
    const config = loadConfig();
    if (!config.internalInterface || !config.externalInterface) {
      return res.status(400).json({ error: '請先選擇外網和內網介面' });
    }
    if (!config.internalRanges || config.internalRanges.length === 0) {
      return res.status(400).json({ error: '請至少新增一個內網 IP 範圍' });
    }

    const internalGateway = config.internalInterface.gateway;
    const externalGateway = config.externalInterface.gateway;

    if (!internalGateway) {
      return res.status(400).json({ error: '內網介面沒有閘道資訊' });
    }
    if (!externalGateway) {
      return res.status(400).json({ error: '外網介面沒有閘道資訊' });
    }

    const results = [];

    // Add routes for internal ranges via internal gateway
    for (const range of config.internalRanges) {
      const { destination, mask } = parseCIDR(range);
      const cmd = `route add ${destination} mask ${mask} ${internalGateway} metric 1`;
      const r = await runRoute(cmd);
      results.push({ cmd, status: r.ok ? 'ok' : 'error', output: r.output });
    }

    // Set default route via external (USB) gateway with low metric
    const defaultCmd = `route add 0.0.0.0 mask 0.0.0.0 ${externalGateway} metric 5`;
    const dr = await runRoute(defaultCmd);
    results.push({ cmd: defaultCmd, status: dr.ok ? 'ok' : 'error', output: dr.output });

    // Set DNS on internal interface
    if (config.internalDnsServers && config.internalDnsServers.length > 0) {
      const dnsStr = config.internalDnsServers.map(d => `"${d}"`).join(',');
      const dnsCmd = `Set-DnsClientServerAddress -InterfaceIndex ${config.internalInterface.index} -ServerAddresses ${dnsStr}`;
      try {
        await runPowerShell(dnsCmd);
        results.push({ cmd: `[DNS] 設定內網 DNS: ${config.internalDnsServers.join(', ')}`, status: 'ok', output: '' });
      } catch (e) {
        results.push({ cmd: '[DNS] 設定內網 DNS', status: 'error', output: e.message });
      }
    }

    // Add NRPT rules for per-domain DNS routing
    if (config.internalDomains && config.internalDomains.length > 0) {
      for (const d of config.internalDomains) {
        const ns = normalizeNamespace(d.namespace);
        const servers = (d.dnsServers || []).map(s => `"${s}"`).join(',');
        if (!ns || !servers) continue;
        // Remove existing rules for same namespace first to avoid duplicates
        const psScript = `
$ErrorActionPreference = 'Stop'
Get-DnsClientNrptRule | Where-Object { $_.Namespace -eq '${ns}' } | Remove-DnsClientNrptRule -Force -ErrorAction SilentlyContinue
Add-DnsClientNrptRule -Namespace '${ns}' -NameServers ${servers}
`;
        try {
          await runPowerShell(psScript);
          results.push({ cmd: `[NRPT] ${ns} -> ${(d.dnsServers || []).join(', ')}`, status: 'ok', output: '' });
        } catch (e) {
          results.push({ cmd: `[NRPT] ${ns}`, status: 'error', output: e.message });
        }
      }
    }

    // Save route status
    config.routeStatus = 'applied';
    saveConfig(config);

    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Clear routes
app.post('/api/clear', async (req, res) => {
  try {
    const config = loadConfig();
    const results = [];

    // Remove internal range routes
    if (config.internalRanges) {
      for (const range of config.internalRanges) {
        const { destination, mask } = parseCIDR(range);
        const cmd = `route delete ${destination} mask ${mask}`;
        const r = await runRoute(cmd);
        results.push({ cmd, status: r.ok ? 'ok' : 'error', output: r.output });
      }
    }

    // Remove the default route we added
    if (config.externalInterface && config.externalInterface.gateway) {
      const cmd = `route delete 0.0.0.0 mask 0.0.0.0 ${config.externalInterface.gateway}`;
      const r = await runRoute(cmd);
      results.push({ cmd, status: r.ok ? 'ok' : 'error', output: r.output });
    }

    // Reset DNS on internal interface to automatic
    if (config.internalInterface && config.internalDnsServers && config.internalDnsServers.length > 0) {
      const dnsCmd = `Set-DnsClientServerAddress -InterfaceIndex ${config.internalInterface.index} -ResetServerAddresses`;
      try {
        await runPowerShell(dnsCmd);
        results.push({ cmd: '[DNS] 恢復自動取得 DNS', status: 'ok', output: '' });
      } catch (e) {
        results.push({ cmd: '[DNS] 恢復自動取得 DNS', status: 'error', output: e.message });
      }
    }

    // Remove NRPT rules added for our domains
    if (config.internalDomains && config.internalDomains.length > 0) {
      for (const d of config.internalDomains) {
        const ns = normalizeNamespace(d.namespace);
        if (!ns) continue;
        const psScript = `
$ErrorActionPreference = 'Stop'
Get-DnsClientNrptRule | Where-Object { $_.Namespace -eq '${ns}' } | Remove-DnsClientNrptRule -Force
`;
        try {
          await runPowerShell(psScript);
          results.push({ cmd: `[NRPT] 移除 ${ns}`, status: 'ok', output: '' });
        } catch (e) {
          results.push({ cmd: `[NRPT] 移除 ${ns}`, status: 'error', output: e.message });
        }
      }
    }

    // Save route status
    config.routeStatus = 'cleared';
    saveConfig(config);

    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Show current NRPT rules
app.get('/api/nrpt', async (req, res) => {
  try {
    const psScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Get-DnsClientNrptRule | ForEach-Object {
  $ns = if ($_.Namespace) { ($_.Namespace -join ';') } else { '' }
  $servers = if ($_.NameServers) { ($_.NameServers -join ',') } else { '' }
  Write-Output "$ns|$servers"
}
`;
    const stdout = await runPowerShell(psScript);
    const rules = [];
    for (const line of stdout.trim().split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const [namespace, servers] = t.split('|');
      rules.push({ namespace: namespace || '', dnsServers: (servers || '').split(',').filter(Boolean) });
    }
    res.json(rules);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Show current route table
app.get('/api/routes', async (req, res) => {
  try {
    const { stdout } = await execAsync('route print', { encoding: 'utf-8' });
    res.json({ output: stdout });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Start ---

app.listen(PORT, () => {
  console.log(`MyRoute 啟動於 http://localhost:${PORT}`);
  // Auto-open browser
  exec(`start http://localhost:${PORT}`);
});
