'use strict';

const http = require('http');
const net = require('net');
const dgram = require('dgram');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT || 8080);
const UUID = (process.env.UUID || 'd9b0e7a2-4c31-4f58-9a6d-37e1c85b2f04').trim();
const UUID_HEX = UUID.replace(/-/g, '').toLowerCase();
const WS_PATH = '/ws';
const CMD_TCP = 1;
const CMD_UDP = 2;
const RESPONSE_HEADER = Buffer.from([0, 0]);
const stats = { connections: 0, active: 0, bytesUp: 0, bytesDown: 0, startedAt: Date.now() };

const DEFAULT_SUB_NODES =
  '\u7f8e\u56fd\u52a0\u5229\u798f\u5c3c\u4e9a\u673a\u623f|edge-node-svc-production.up.railway.app:443;\u65b0\u52a0\u5761\u673a\u623f|edge-node-svc-sg-production.up.railway.app:443';

function parseSubNodes() {
  const raw = (process.env.SUB_NODES || DEFAULT_SUB_NODES).trim();
  if (!raw) return [];
  const out = [];
  for (const item of raw.split(';')) {
    const s = item.trim();
    if (!s) continue;
    const idx = s.indexOf('|');
    if (idx < 0) continue;
    const name = s.slice(0, idx).trim();
    let host = s.slice(idx + 1).trim();
    if (!name || !host) continue;
    let port = 443;
    const m = /^([^:]+):(\d+)$/.exec(host);
    if (m) {
      host = m[1];
      port = Number(m[2]);
    }
    out.push({ name, host, port });
  }
  return out;
}

function resolveNodes(reqHost) {
  const configured = parseSubNodes();
  if (configured.length) return configured;
  const host = String(reqHost || '').split(':')[0] || 'localhost';
  return [{ name: '\u9ed8\u8ba4\u8282\u70b9', host, port: PORT }];
}

function buildVlessLink(node) {
  const isTls = node.port === 443;
  const params = new URLSearchParams();
  params.set('encryption', 'none');
  if (isTls) {
    params.set('security', 'tls');
    params.set('sni', node.host);
  } else {
    params.set('security', 'none');
  }
  params.set('type', 'ws');
  params.set('host', node.host);
  params.set('path', WS_PATH);
  return 'vless://' + UUID + '@' + node.host + ':' + node.port + '?' + params.toString() + '#' + encodeURIComponent(node.name);
}

function buildSubscription(nodes) {
  return nodes.map(buildVlessLink).join('\n');
}

function parseVlessHeader(buf) {
  if (buf.length < 18) return null;
  if (buf[0] !== 0) return null;
  const uuid = buf.subarray(1, 17).toString('hex').toLowerCase();
  const addonLen = buf[17];
  let off = 18 + addonLen;
  if (buf.length < off + 4) return null;
  const cmd = buf[off];
  const port = buf.readUInt16BE(off + 1);
  const atyp = buf[off + 3];
  off += 4;
  let host = '';
  if (atyp === 1) {
    if (buf.length < off + 4) return null;
    host = Array.from(buf.subarray(off, off + 4)).join('.');
    off += 4;
  } else if (atyp === 2) {
    if (buf.length < off + 1) return null;
    const len = buf[off];
    if (buf.length < off + 1 + len) return null;
    host = buf.subarray(off + 1, off + 1 + len).toString('utf8');
    off += 1 + len;
  } else if (atyp === 3) {
    if (buf.length < off + 16) return null;
    const parts = [];
    for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(off + i).toString(16));
    host = parts.join(':');
    off += 16;
  } else {
    return null;
  }
  return { uuid, cmd, host, port, payload: buf.subarray(off) };
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch (_) {
    url = { pathname: '/', searchParams: new URLSearchParams() };
  }
  const path = url.pathname;

  if (path === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('ok');
  }

  if (path === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      ok: true,
      uuid: UUID,
      region: process.env.RAILWAY_REGION || null,
      uptimeSeconds: Math.floor((Date.now() - stats.startedAt) / 1000),
      nodes: resolveNodes(req.headers.host),
      stats,
    }, null, 2));
  }

  if (path === '/sub' || path === '/sub/raw') {
    const plain = buildSubscription(resolveNodes(req.headers.host));
    if (path === '/sub/raw') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(plain);
    }
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Subscription-Userinfo': 'upload=0; download=0; total=0; expire=0',
    });
    return res.end(Buffer.from(plain, 'utf8').toString('base64'));
  }

  if (path === '/qr') {
    const target = url.searchParams.get('u') || ('http://' + req.headers.host + '/sub');
    try {
      const png = await QRCode.toBuffer(target, { width: 512, margin: 2, errorCorrectionLevel: 'M' });
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(png);
    } catch (_) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('qr error');
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const path = (req.url || '').split('?')[0];
  if (path !== WS_PATH) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  let parsed = false;
  let closed = false;
  let cmd = 0;
  let targetHost = '';
  let targetPort = 0;
  let tcp = null;
  let udp = null;
  let udpReady = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    stats.active = Math.max(0, stats.active - 1);
    try { if (tcp) tcp.destroy(); } catch (_) {}
    try { if (udp) udp.close(); } catch (_) {}
    try { ws.close(); } catch (_) {}
  };

  const startTcp = (host, port, payload) => {
    tcp = net.connect({ host, port }, () => {
      console.log('[relay] tcp ' + host + ':' + port);
      if (ws.readyState === ws.OPEN) ws.send(RESPONSE_HEADER, { binary: true });
      if (payload && payload.length) tcp.write(payload);
    });
    tcp.setTimeout(300000, cleanup);
    tcp.on('data', (chunk) => {
      stats.bytesDown += chunk.length;
      if (ws.readyState === ws.OPEN) ws.send(chunk, { binary: true });
    });
    tcp.on('error', cleanup);
    tcp.on('close', cleanup);
    tcp.on('timeout', cleanup);
  };

  const startUdp = (host, port, payload) => {
    udp = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    udp.on('error', cleanup);
    udp.on('message', (msg) => {
      stats.bytesDown += msg.length;
      if (ws.readyState === ws.OPEN) ws.send(msg, { binary: true });
    });
    udp.bind(() => {
      udpReady = true;
      console.log('[relay] udp ' + host + ':' + port);
      if (ws.readyState === ws.OPEN) ws.send(RESPONSE_HEADER, { binary: true });
      if (payload && payload.length) udp.send(payload, port, host);
    });
  };

  ws.on('message', (data) => {
    const buf = Buffer.from(data);
    stats.bytesUp += buf.length;
    if (!parsed) {
      const header = parseVlessHeader(buf);
      if (!header || header.uuid !== UUID_HEX) return cleanup();
      parsed = true;
      cmd = header.cmd;
      targetHost = header.host;
      targetPort = header.port;
      stats.connections += 1;
      stats.active += 1;
      if (cmd === CMD_TCP) return startTcp(targetHost, targetPort, header.payload);
      if (cmd === CMD_UDP) return startUdp(targetHost, targetPort, header.payload);
      return cleanup();
    }
    if (cmd === CMD_TCP && tcp && !tcp.destroyed) {
      tcp.write(buf);
    } else if (cmd === CMD_UDP && udp && udpReady) {
      udp.send(buf, targetPort, targetHost);
    }
  });

  ws.on('close', cleanup);
  ws.on('error', cleanup);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('listening on :' + PORT);
});
