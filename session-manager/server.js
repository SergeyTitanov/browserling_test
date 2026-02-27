const express = require('express');
const cors = require('cors');
const path = require('path');
const Docker = require('dockerode');
const { getSession, setSession, getSessionMeta } = require('./redis');

const app = express();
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
    const baseUrl = `${protocol}://${host.split(':')[0]}`;
    const noVncUrl = meta.port === 6080 && baseUrl.includes('localhost')
      ? `${baseUrl}:6080`
      : `${baseUrl}:${meta.port}`;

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

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Session Manager listening on ${PORT}`);
});
