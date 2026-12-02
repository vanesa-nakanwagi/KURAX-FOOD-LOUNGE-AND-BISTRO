import Redis from 'ioredis';

let redisClient = null;

export function getRedisClient() {
  return redisClient;
}

export function isRedisReady() {
  return redisClient?.status === 'ready';
}

export async function initRedis() {
  if (redisClient) return redisClient;

  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    console.warn('[cache] REDIS_URL is not configured; PostgreSQL fallback will be used.');
    return null;
  }

  const connectTimeout = Number(process.env.REDIS_CONNECT_TIMEOUT_MS || 5000);
  const commandTimeout = Number(process.env.REDIS_COMMAND_TIMEOUT_MS || 3000);
  const reconnectDelay = Number(process.env.REDIS_RECONNECT_DELAY_MS || 250);
  const maxReconnectDelay = Number(process.env.REDIS_MAX_RECONNECT_DELAY_MS || 5000);

  redisClient = new Redis(url, {
    lazyConnect: true,
    connectTimeout,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy(times) {
      if (times > 50) return null;
      return Math.min(reconnectDelay * 2 ** Math.min(times - 1, 6), maxReconnectDelay);
    },
  });

  redisClient.on('connect', () => console.log('[cache] Redis connecting'));
  redisClient.on('ready', () => {
    console.log('[cache] Redis ready');
    import('../utils/cache.js')
      .then(({ flushPendingInvalidations }) => flushPendingInvalidations())
      .catch((error) => {
        console.error(`[cache] pending invalidation replay error: ${error.message}`);
      });
  });
  redisClient.on('error', (error) => {
    console.error(`[cache] Redis error: ${error.message}`);
  });
  redisClient.on('close', () => console.warn('[cache] Redis connection closed'));
  redisClient.on('reconnecting', (delay) => {
    console.warn(`[cache] Redis reconnecting in ${delay}ms`);
  });

  try {
    await redisClient.connect();
  } catch (error) {
    console.warn(`[cache] Redis unavailable at startup: ${error.message}; continuing with PostgreSQL.`);
  }

  return redisClient;
}

export async function closeRedis() {
  if (!redisClient) return;
  await redisClient.quit().catch((error) => {
    console.warn(`[cache] Redis shutdown warning: ${error.message}`);
  });
  redisClient = null;
}
