// Health, auth, departments, users.
const { query } = require('../config/db');
const authService = require('../services/authService');
const { AppError } = require('../utils/errors');
const { positiveInt, oneOf, text, pagination } = require('../utils/validate');

async function health(req, res) {
  let database = 'ok';
  let lastRun = null;
  try {
    const r = await query(`SELECT id, status, started_at, inserted FROM fetch_runs ORDER BY id DESC LIMIT 1`);
    lastRun = r.rows[0] || null;
  } catch {
    database = 'unavailable';
  }
  res.status(database === 'ok' ? 200 : 503).json({ status: database === 'ok' ? 'ok' : 'degraded', database, last_fetch_run: lastRun, time: new Date().toISOString() });
}

async function login(req, res) {
  const body = req.body || {};
  const userId = text(body.user_id, 'user_id', { required: true, max: 20 });
  const otp = text(body.otp, 'otp', { required: true, max: 10 });
  const result = await authService.login(userId, otp);
  if (!result) throw new AppError(401, 'Invalid user id or OTP');
  res.json(result);
}

async function me(req, res) {
  const r = await query(
    `SELECT u.user_id, u.role, u.department_id, d.name AS department, u.designation, u.is_demo
       FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.user_id = $1`,
    [req.user.sub],
  );
  res.json(r.rows[0]);
}

async function departments(req, res) {
  const r = await query(`
    SELECT d.id, d.name,
           count(c.id) FILTER (WHERE c.status <> 'COUNTER_FILED')::int AS open_cases,
           (SELECT count(*)::int FROM department_aliases a WHERE a.department_id = d.id) AS aliases
      FROM departments d LEFT JOIN court_cases c ON c.department_id = d.id
     GROUP BY d.id ORDER BY d.name`);
  res.json(r.rows);
}

// CCMS cell: all users. Nodal officer: own department. ASO: only themself.
async function users(req, res) {
  const q = req.query;
  const { page, page_size } = pagination(q);
  const role = oneOf(q.role, 'role', ['CCMS_CELL', 'DEPT_ADMIN', 'SECTION_ASO', 'DEPUTY_SECRETARY']);
  const deptFilter = positiveInt(q.department_id, 'department_id');
  const search = text(q.search, 'search', { max: 50 });

  const params = [];
  const where = [];
  if (req.user.role === 'DEPT_ADMIN') {
    params.push(req.user.dept);
    where.push(`u.department_id = $${params.length}`);
  } else if (req.user.role === 'SECTION_ASO') {
    params.push(req.user.sub);
    where.push(`u.user_id = $${params.length}`);
  }
  if (role) {
    params.push(role);
    where.push(`u.role = $${params.length}`);
  }
  if (deptFilter) {
    params.push(deptFilter);
    where.push(`u.department_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    where.push(`(u.user_id ILIKE $${params.length} OR u.designation ILIKE $${params.length})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (await query(`SELECT count(*)::int AS n FROM users u ${whereSql}`, params)).rows[0].n;
  params.push(page_size, (page - 1) * page_size);
  // Mobile numbers are not returned by the API.
  const r = await query(
    `SELECT u.user_id, u.role, u.department_id, d.name AS department, u.designation, u.is_active, u.is_demo,
            (SELECT count(*)::int FROM court_cases c WHERE c.current_aso_id = u.user_id AND c.status = 'WITH_ASO') AS open_assigned_cases
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       ${whereSql} ORDER BY u.user_id LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  res.json({ page, page_size, total, items: r.rows });
}

module.exports = { health, login, me, departments, users };
