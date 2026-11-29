// Minimal authentication: user id + OTP (simulated with one demo code), signed token (HMAC-SHA256).
// No extra dependency; the token format is base64url(payload).base64url(signature).
const crypto = require('crypto');
const config = require('../config');
const { query } = require('../config/db');

const b64 = (buf) => Buffer.from(buf).toString('base64url');

function sign(payload) {
  const body = b64(JSON.stringify(payload));
  const sig = b64(crypto.createHmac('sha256', config.auth.secret).update(body).digest());
  return `${body}.${sig}`;
}

function verify(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const expected = b64(crypto.createHmac('sha256', config.auth.secret).update(body).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload.exp || payload.exp < Date.now()) return null;
  return payload;
}

async function login(userId, otp) {
  const a = Buffer.from(String(otp || ''));
  const b = Buffer.from(config.auth.demoOtp);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const r = await query(
    `SELECT u.user_id, u.role, u.department_id, d.name AS department, u.designation
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
      WHERE u.user_id = $1 AND u.is_active`,
    [userId],
  );
  if (!r.rowCount) return null;
  const user = r.rows[0];
  const token = sign({ sub: user.user_id, role: user.role, dept: user.department_id, exp: Date.now() + config.auth.tokenHours * 3600 * 1000 });
  return { token, user };
}

module.exports = { login, sign, verify };
