// Tiny input validators. They throw AppError(422) with a clear message.
const { AppError } = require('./errors');

function positiveInt(value, name, { required = false, max } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new AppError(422, `${name} is required`);
    return undefined;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || (max !== undefined && n > max)) throw new AppError(422, `${name} must be a whole number${max ? ` up to ${max}` : ''}`);
  return n;
}

function oneOf(value, name, allowed, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new AppError(422, `${name} is required`);
    return undefined;
  }
  if (!allowed.includes(value)) throw new AppError(422, `${name} must be one of: ${allowed.join(', ')}`);
  return value;
}

function text(value, name, { required = false, max = 500 } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw new AppError(422, `${name} is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw new AppError(422, `${name} must be text`);
  const s = value.trim();
  if (s.length > max) throw new AppError(422, `${name} must be at most ${max} characters`);
  return s;
}

function pagination(q) {
  return {
    page: positiveInt(q.page, 'page') || 1,
    page_size: Math.min(positiveInt(q.page_size, 'page_size') || 25, 100),
  };
}

module.exports = { positiveInt, oneOf, text, pagination };
