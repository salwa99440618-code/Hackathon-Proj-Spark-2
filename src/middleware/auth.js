const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');
const { unauthorized, forbidden } = require('../lib/errors');

const signToken = (user) => jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });

/** Verifies the bearer token, reloads the user (status may have changed) and enforces role + active status. */
const requireAuth = (...roles) => (req, _res, next) => {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(unauthorized());
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    return next(unauthorized('Invalid or expired token'));
  }
  const user = db.get().prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
  if (!user) return next(unauthorized('User no longer exists'));
  if (user.status !== 'active') return next(forbidden(`Account is ${user.status}`));
  if (roles.length && !roles.includes(user.role)) return next(forbidden(`Requires role: ${roles.join(' or ')}`));
  req.user = user;
  return next();
};

const PII_KEYS = new Set(['full_name', 'email', 'university_id', 'password_hash', 'student_id']);

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!PII_KEYS.has(k)) out[k] = scrub(v);
    return out;
  }
  return value;
}

/**
 * Defence in depth for admin/helper routers: strips real name, university_id, email (and internal
 * student ids) from every JSON response, even if a handler accidentally selects them.
 */
const stripPii = (_req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => json(scrub(body));
  next();
};

module.exports = { signToken, requireAuth, stripPii };
