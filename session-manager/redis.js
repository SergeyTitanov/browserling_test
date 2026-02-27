const Redis = require('ioredis');

const redisUrl = process.env.REDIS_URL || 'redis://redis:6379';
const client = new Redis(redisUrl);

client.on('error', (err) => console.error('Redis error:', err));

async function getSession(ip) {
  return client.get(`session:${ip}`);
}

async function setSession(ip, sessionId, port, ttlMinutes = 60) {
  const key = `session:${ip}`;
  const metaKey = `meta:${sessionId}`;
  await client.setex(key, ttlMinutes * 60, sessionId);
  await client.setex(metaKey, ttlMinutes * 60, JSON.stringify({ port }));
}

async function getSessionMeta(sessionId) {
  const data = await client.get(`meta:${sessionId}`);
  return data ? JSON.parse(data) : null;
}

async function deleteSession(ip) {
  const sessionId = await client.get(`session:${ip}`);
  if (sessionId) {
    await client.del(`session:${ip}`);
    await client.del(`meta:${sessionId}`);
  }
  return sessionId;
}

module.exports = { client, getSession, setSession, getSessionMeta, deleteSession };
