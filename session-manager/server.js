const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const Docker = require('dockerode');
const httpProxy = require('http-proxy');
const { getSession, setSession, getSessionMeta } = require('./redis');

const app = express();
const proxy = httpProxy.createProxyServer({});
const NOVNC_BACKEND_HOST = process.env.NOVNC_BACKEND_HOST || '127.0.0.1';
app.use(cors());
app.use(express.json());

// Serve frontend: in Docker image it's /app/frontend, locally ../frontend
const frontendDir = path.join(__dirname, 'frontend');
const fallbackFrontend = path.join(__dirname, '..', 'frontend');
const frontendServe = require('fs').existsSync(frontendDir) ? frontendDir : fallbackFrontend;
app.use(express.static(frontendServe));
app.get('/', (req, res) => res.sendFile(path.join(frontendServe, 'index.html')));

const SESSION_TTL_MINUTES = 60;
const BROWSER_IMAGE = process.env.BROWSER_IMAGE || 'remote-browser:latest';
const DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';

let docker;
try {
  docker = new Docker({ socketPath: DOCKER_SOCKET });
} catch (e) {
  console.warn('Docker not available (socket). Will use mock mode for sessions.');
  docker = null;
}

function getClientIp(req) {
  return req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || req.connection?.remoteAddress || '127.0.0.1';
}

function nextPort() {
  const base = 6080;
  const used = new Set(global.__usedPorts || []);
  global.__usedPorts = used;
  for (let p = base; p < base + 100; p++) {
    if (!used.has(p)) {
      used.add(p);
      return p;
    }
  }
  throw new Error('No free port');
}

function waitForPort(host, port, maxWaitMs = 45000) {
  const net = require('net');
  const start = Date.now();
  return new Promise((resolve) => {
    function tryConnect() {
      const sock = net.connect(port, host, () => {
        sock.destroy();
        return resolve(true);
      });
      sock.on('error', () => {
        if (Date.now() - start >= maxWaitMs) return resolve(false);
        setTimeout(tryConnect, 2000);
      });
    }
    tryConnect();
  });
}

async function createBrowserContainer(sessionId) {
  if (!docker) {
    return { port: 6080, containerId: 'mock' };
  }
  const hostPort = nextPort();
  const container = await docker.createContainer({
    Image: BROWSER_IMAGE,
    name: `browser-${sessionId}`,
    HostConfig: {
      PortBindings: {
        '6080/tcp': [{ HostPort: String(hostPort) }],
      },
      AutoRemove: true,
    },
    Env: [`SESSION_ID=${sessionId}`, `SESSION_TTL=${SESSION_TTL_MINUTES}`],
  });
  await container.start();
  const ready = await waitForPort(NOVNC_BACKEND_HOST, hostPort);
  if (!ready) console.warn('noVNC not ready in time for session', sessionId);
  return { port: hostPort, containerId: container.id };
}

app.get('/api/session', async (req, res) => {
  const ip = getClientIp(req);
  try {
    let sessionId = await getSession(ip);
    let meta = sessionId ? await getSessionMeta(sessionId) : null;

    if (!sessionId || !meta) {
      sessionId = `sess-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const { port } = await createBrowserContainer(sessionId);
      await setSession(ip, sessionId, port, SESSION_TTL_MINUTES);
      meta = { port };
    }

    const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost';
    const protocol = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const baseUrl = `${protocol}://${host}`;
    // noVNC через тот же порт (удобно при SSH-туннеле: один туннель 3000)
    const noVncUrl = `${baseUrl}/novnc-proxy/${sessionId}/`;

    res.json({
      sessionId,
      noVncUrl,
      expiresInMinutes: SESSION_TTL_MINUTES,
      warningAtMinutes: 55,
    });
  } catch (err) {
    console.error('Session error:', err);
    res.status(500).json({ error: 'Failed to get or create session' });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

// Прокси noVNC: один порт 3000 (работает с SSH-туннелем)
app.use('/novnc-proxy/:sessionId', async (req, res, next) => {
  const { sessionId } = req.params;
  const meta = await getSessionMeta(sessionId);
  if (!meta || !meta.port) {
    return res.status(404).send('Session not found');
  }
  const target = `http://${NOVNC_BACKEND_HOST}:${meta.port}`;
  proxy.web(req, res, {
    target,
    changeOrigin: true,
    pathRewrite: { ['^/novnc-proxy/' + sessionId]: '' },
  }, (err) => {
    if (err) {
      console.error('Proxy error', { target, code: err.code, message: err.message });
      if (!res.headersSent) {
        res.status(502).setHeader('Content-Type', 'text/html; charset=utf-8').send(
          '<!DOCTYPE html><html><body><p>Запуск браузера…</p><script>window.parent.postMessage({type:"novnc-retry"}, "*");</script></body></html>'
        );
      }
    }
  });
});

proxy.on('error', (err, req, res) => {
  if (!res.headersSent) res.status(502).send('Bad Gateway');
});

const PORT = process.env.PORT || 3000;
const server = http.createServer(app);

server.on('upgrade', (req, socket, head) => {
  const match = req.url.match(/^\/novnc-proxy\/([^/]+)(\/.*)?$/);
  if (!match) {
    socket.destroy();
    return;
  }
  const sessionId = match[1];
  const restPath = match[2] || '/';
  getSessionMeta(sessionId).then((meta) => {
    if (!meta || !meta.port) {
      socket.destroy();
      return;
    }
    req.url = restPath;
    const target = `http://${NOVNC_BACKEND_HOST}:${meta.port}`;
    proxy.ws(req, socket, head, { target });
  }).catch(() => socket.destroy());
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Session Manager listening on ${PORT}`);
});
