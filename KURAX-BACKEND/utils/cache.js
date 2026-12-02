import crypto from 'node:crypto';
import { getRedisClient, isRedisReady } from '../config/redis.js';
import { readSessionToken } from '../middleware/sessionTokens.js';

const namespace = String(process.env.CACHE_NAMESPACE || 'kurax:local').trim() || 'kurax:local';
const inflightLoads = new Map();
const pendingInvalidationGroups = new Set();

function normalizedValue(value) {
  if (value && typeof value === 'object') return value;
  return null;
}

function stableSerialize(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${stableSerialize(value[key])}`
    )).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function buildCacheKey({
  resource,
  businessDate = '',
  authorization = {},
  filters = {},
}) {
  if (!resource) throw new Error('Cache resource is required.');
  const role = String(authorization.role || 'ANONYMOUS').trim().toUpperCase() || 'ANONYMOUS';
  const staffId = authorization.staffId == null ? 'none' : String(authorization.staffId);
  const station = String(authorization.station || 'all').trim().toUpperCase() || 'ALL';
  const scope = String(authorization.scope || 'restaurant').trim().toLowerCase() || 'restaurant';
  const filterDigest = crypto.createHash('sha256')
    .update(stableSerialize(filters))
    .digest('hex')
    .slice(0, 16);
  const date = String(businessDate || 'none');
  return `${namespace}:v1:${resource}:date=${date}:scope=${scope}:role=${role}:staff=${staffId}:station=${station}:filters=${filterDigest}`;
}

export function authorizationContext(req = {}) {
  let bearerSession = {};
  const token = req.headers?.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  if (token) {
    try {
      bearerSession = readSessionToken(token);
    } catch {
      bearerSession = {};
    }
  }
  const session = req.cacheAuthorization || req.staffActor || req.inventoryActor || bearerSession;
  return {
    scope: session.scope || 'restaurant',
    role: session.role || '',
    staffId: session.id || '',
    station: session.station || '',
  };
}

export async function cacheGet(key) {
  if (!isRedisReady()) {
    console.warn(`[cache] read skipped: Redis unavailable ${key}`);
    return null;
  }
  try {
    const value = await getRedisClient().get(key);
    if (value === null) {
      console.log(`[cache] miss ${key}`);
      return null;
    }
    console.log(`[cache] hit ${key}`);
    return JSON.parse(value);
  } catch (error) {
    console.error(`[cache] read error ${key}: ${error.message}`);
    return null;
  }
}

export async function cacheSet(key, value, ttlSeconds, groups = []) {
  if (!isRedisReady()) {
    console.warn(`[cache] write skipped: Redis unavailable ${key}`);
    return false;
  }
  const serializable = normalizedValue(value);
  if (serializable === null) {
    console.warn(`[cache] skipped write for non-cacheable value ${key}`);
    return false;
  }
  const ttl = Number(ttlSeconds);
  if (!Number.isFinite(ttl) || ttl <= 0) {
    console.warn(`[cache] skipped write with invalid TTL ${key}`);
    return false;
  }

  const client = getRedisClient();
  try {
    await client.set(key, JSON.stringify(serializable), 'EX', Math.floor(ttl));
    if (groups.length) {
      const pipeline = client.pipeline();
      for (const group of new Set(groups)) {
        pipeline.sadd(`${namespace}:group:${group}`, key);
      }
      await pipeline.exec();
    }
    console.log(`[cache] write ${key} ttl=${Math.floor(ttl)} groups=${groups.join(',') || 'none'}`);
    return true;
  } catch (error) {
    console.error(`[cache] write error ${key}: ${error.message}`);
    return false;
  }
}

export async function deleteCacheKey(key) {
  if (!isRedisReady()) return false;
  try {
    await getRedisClient().del(key);
    console.log(`[cache] invalidated key ${key}`);
    return true;
  } catch (error) {
    console.error(`[cache] invalidation error ${key}: ${error.message}`);
    return false;
  }
}

export async function invalidateCacheGroups(groups) {
  const uniqueGroups = [...new Set(groups.filter(Boolean))];
  if (!uniqueGroups.length) return true;
  if (!isRedisReady()) {
    for (const group of uniqueGroups) pendingInvalidationGroups.add(group);
    console.warn(`[cache] invalidation queued: Redis unavailable groups=${uniqueGroups.join(',')}`);
    return false;
  }

  const client = getRedisClient();
  try {
    const pipeline = client.pipeline();
    for (const group of uniqueGroups) {
      pipeline.smembers(`${namespace}:group:${group}`);
    }
    const results = await pipeline.exec();
    const keys = new Set();
    for (const [error, members] of results) {
      if (error) throw error;
      for (const key of members) keys.add(key);
    }
    if (keys.size) await client.del(...keys);
    await client.del(...uniqueGroups.map((group) => `${namespace}:group:${group}`));
    console.log(`[cache] invalidated groups=${uniqueGroups.join(',')} keys=${keys.size}`);
    return true;
  } catch (error) {
    console.error(`[cache] group invalidation error ${uniqueGroups.join(',')}: ${error.message}`);
    return false;
  }
}

export async function flushPendingInvalidations() {
  if (!pendingInvalidationGroups.size) return true;
  const groups = [...pendingInvalidationGroups];
  const invalidated = await invalidateCacheGroups(groups);
  if (invalidated) {
    for (const group of groups) pendingInvalidationGroups.delete(group);
  }
  return invalidated;
}

export async function getOrLoad({
  key,
  ttlSeconds,
  groups = [],
  load,
}) {
  if (!key || typeof load !== 'function') {
    throw new Error('Cache key and loader are required.');
  }

  const cached = await cacheGet(key);
  if (cached !== null) return cached;

  if (inflightLoads.has(key)) return inflightLoads.get(key);

  const promise = (async () => {
    const loaded = await load();
    if (loaded !== null && loaded !== undefined) {
      await cacheSet(key, loaded, ttlSeconds, groups);
    } else {
      console.warn(`[cache] skipped write for incomplete result ${key}`);
    }
    return loaded;
  })();
  inflightLoads.set(key, promise);
  try {
    return await promise;
  } finally {
    inflightLoads.delete(key);
  }
}

export function cacheSuccessfulResponse({
  resource,
  ttlSeconds,
  groups = [],
  extraFilters = {},
}) {
  return async (req, res, next) => {
    const key = buildCacheKey({
      resource,
      businessDate: req.businessDate || req.query.date || req.query.startDate || req.query.endDate || '',
      authorization: authorizationContext(req),
      filters: {
        ...req.query,
        ...req.params,
        ...extraFilters,
      },
    });

    const cached = await cacheGet(key);
    if (cached !== null) {
      return res.json(cached);
    }

    const sendJson = res.json.bind(res);
    res.json = async (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300 && body !== null && body !== undefined) {
        if (!Array.isArray(body) && typeof body === 'object' && Object.hasOwn(body, 'error')) {
          return sendJson(body);
        }
        await cacheSet(key, body, ttlSeconds, groups);
      }
      return sendJson(body);
    };
    return next();
  };
}
