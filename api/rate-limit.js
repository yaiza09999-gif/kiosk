const buckets = new Map();
let lastSweep = 0;

const positiveInteger = (value, fallback) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const normalizeAddress = value => String(value || 'unknown').replace(/^::ffff:/, '');

export const clientAddress = req => {
  const peer = normalizeAddress(req.socket?.remoteAddress);
  const forwarded = req.get?.('x-forwarded-for');
  if (forwarded && ['127.0.0.1', '::1'].includes(peer)) return normalizeAddress(forwarded.split(',')[0].trim());
  return peer;
};

export const createRateLimiter = ({ name, limit, windowMs, key = clientAddress }) => {
  const max = positiveInteger(limit, 10);
  const duration = positiveInteger(windowMs, 60_000);
  const prefix = `${name}:`;

  const middleware = (req, res, next) => {
    const now = Date.now();
    if (now - lastSweep > 60_000) {
      for (const [storedKey, stored] of buckets) if (stored.resetAt <= now) buckets.delete(storedKey);
      lastSweep = now;
    }
    const bucketKey = prefix + key(req);
    let bucket = buckets.get(bucketKey);
    if (!bucket || bucket.resetAt <= now) bucket = { count: 0, resetAt: now + duration };
    bucket.count += 1;
    buckets.set(bucketKey, bucket);

    const remaining = Math.max(0, max - bucket.count);
    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(remaining));
    res.set('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'ส่งคำขอบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่' });
    }
    next();
  };

  middleware.reset = req => buckets.delete(prefix + key(req));
  return middleware;
};

export const clearRateLimits = () => buckets.clear();

