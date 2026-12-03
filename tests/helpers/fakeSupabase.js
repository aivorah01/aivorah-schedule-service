// In-memory stand-in for the Supabase query builder, for Week at a Glance
// tests. Unlike the chain mocks in the older tests it APPLIES the filters
// (eq / neq / in / gte / lte / lt / is / or), so a test proves that a query is
// really scoped — e.g. a parent's request never returns another child's rows.
// Embedded selects ("users!fk(...)") are not resolved: put the joined object
// on the row itself in the fixture.

function parseOr(expr) {
  return String(expr).split(',').map((part) => {
    const [col, op, ...rest] = part.split('.');
    return { col, op, value: rest.join('.') };
  });
}

function matchOne(row, { col, op, value }) {
  const v = row[col];
  if (op === 'eq') return String(v) === String(value);
  if (op === 'is') return value === 'null' ? v === null || v === undefined : String(v) === value;
  if (op === 'in') return value.replace(/^\(|\)$/g, '').split(',').includes(String(v));
  throw new Error(`fake or(): unsupported op ${op}`);
}

function createFake() {
  const fake = { tables: {}, calls: [] };
  fake.reset = (tables = {}) => { fake.tables = tables; fake.calls = []; };
  fake.callsFor = (table) => fake.calls.filter((c) => c.table === table);

  fake.from = (table) => {
    const call = { table, ops: [] };
    fake.calls.push(call);
    const filters = [];
    const chain = {};
    const add = (name, fn) => {
      chain[name] = (...args) => { call.ops.push([name, ...args]); if (fn) filters.push(fn(...args)); return chain; };
    };
    add('select');
    add('order');
    add('limit');
    let mutation;
    chain.insert = (row) => { mutation = { kind: 'insert', row }; return chain; };
    chain.update = (row) => { mutation = { kind: 'update', row }; return chain; };
    chain.delete = () => { mutation = { kind: 'delete' }; return chain; };
    add('eq', (c, v) => (r) => String(r[c]) === String(v));
    add('neq', (c, v) => (r) => String(r[c]) !== String(v));
    add('in', (c, arr) => (r) => arr.map(String).includes(String(r[c])));
    add('gte', (c, v) => (r) => r[c] != null && String(r[c]) >= String(v));
    add('lte', (c, v) => (r) => r[c] != null && String(r[c]) <= String(v));
    add('lt', (c, v) => (r) => r[c] != null && String(r[c]) < String(v));
    add('is', (c, v) => (r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v));
    add('or', (expr) => { const parts = parseOr(expr); return (r) => parts.some((p) => matchOne(r, p)); });

    const rows = () => {
      const existing = fake.tables[table] || [];
      if (mutation?.kind === 'insert') {
        fake.tables[table] = [...existing, mutation.row];
        return [mutation.row];
      }
      const matching = existing.filter(r => filters.every(f => f(r)));
      if (mutation?.kind === 'update') matching.forEach(row => Object.assign(row, mutation.row));
      if (mutation?.kind === 'delete') fake.tables[table] = existing.filter(row => !matching.includes(row));
      return matching;
    };
    chain.maybeSingle = () => Promise.resolve({ data: rows()[0] || null, error: null });
    chain.single = () => Promise.resolve({ data: rows()[0] || null, error: null });
    chain.then = (resolve, reject) => Promise.resolve({ data: rows(), error: null }).then(resolve, reject);
    return chain;
  };
  return fake;
}

module.exports = { createFake };
