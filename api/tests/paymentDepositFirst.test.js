jest.mock('../src/db', () => ({ query: jest.fn(), pool: { connect: jest.fn() } }));
jest.mock('../src/services/permissionService', () => ({ resolveEffectivePermissions: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { pool } = require('../src/db');
const { resolveEffectivePermissions } = require('../src/services/permissionService');
const paymentsRouter = require('../src/routes/payments');

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const EMPLOYEE_ID = '33333333-3333-4333-8333-333333333333';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { employeeId: EMPLOYEE_ID }; next(); });
  app.use('/api/Payments', paymentsRouter);
  return app;
}

function makeClient(balance) {
  const client = {
    release: jest.fn(),
    query: jest.fn(async (sql, params) => {
      if (/AS total_deposited/.test(sql)) return { rows: [{ total_deposited: String(balance), total_used: '0', total_refunded: '0' }] };
      if (/SELECT residual FROM saleorders/.test(sql)) return { rows: [{ residual: '10000000' }] };
      if (/INSERT INTO payments/.test(sql)) return { rows: [{ id: 'pay-1', customer_id: params[0], amount: params[2] }] };
      if (/INSERT INTO payment_allocations/.test(sql)) return { rows: [] };
      return { rows: [] };
    }),
  };
  pool.connect.mockResolvedValue(client);
  return client;
}

const pay = (body) => request(makeApp()).post('/api/Payments').send({
  customer_id: CUSTOMER_ID,
  amount: 1000000,
  method: 'cash',
  cash_amount: 1000000,
  allocations: [{ invoice_id: ORDER_ID, allocated_amount: 1000000 }],
  ...body,
});

function insertedSkip(client) {
  const [, params] = client.query.mock.calls.find(([sql]) => /INSERT INTO payments/.test(sql));
  return params.slice(14);
}

describe('POST /api/Payments uses the deposit first (INV-028)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resolveEffectivePermissions.mockResolvedValue({ effectivePermissions: ['payment.add'], locations: [] });
  });

  it('stores the reason, note and employee when an available deposit is skipped', async () => {
    const client = makeClient(5000000);
    const res = await pay({ deposit_skip_reason: 'other', deposit_skip_note: ' giữ cho niềng ' });
    expect(res.status).toBe(201);
    expect(insertedSkip(client)).toEqual(['other', 'giữ cho niềng', EMPLOYEE_ID]);
  });

  it('records not_given when an old client skips the deposit without a reason', async () => {
    const client = makeClient(5000000);
    expect((await pay({})).status).toBe(201);
    expect(insertedSkip(client)).toEqual(['not_given', null, EMPLOYEE_ID]);
  });

  it.each([
    ['there is no deposit', 0, {}],
    ['the whole payment uses the deposit', 5000000, { method: 'deposit', deposit_used: 1000000, cash_amount: 0 }],
    ['the whole balance is used and cash pays the rest', 400000, { method: 'mixed', deposit_used: 400000, cash_amount: 600000 }],
  ])('stores no skip when %s, even if the client sends a reason', async (_name, balance, body) => {
    const client = makeClient(balance);
    expect((await pay({ ...body, deposit_skip_reason: 'customer_request' })).status).toBe(201);
    expect(insertedSkip(client)).toEqual([null, null, null]);
  });

  it.each([
    ['mixed use above the balance', { method: 'mixed', deposit_used: 500000, cash_amount: 500000 }],
    ['method deposit above the balance, even with deposit_used 0', { method: 'deposit', deposit_used: 0, cash_amount: 0 }],
  ])('rejects %s and saves nothing', async (_name, body) => {
    const client = makeClient(400000);
    const res = await pay(body);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('B_DEPOSIT_INSUFFICIENT');
    const sql = client.query.mock.calls.map(([q]) => q);
    expect(sql).toContain('ROLLBACK');
    expect(sql.some((q) => /INSERT INTO payments/.test(q))).toBe(false);
  });

  it('requires a note for reason "other"', async () => {
    makeClient(5000000);
    const res = await pay({ deposit_skip_reason: 'other', deposit_skip_note: '  ' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('U_DEPOSIT_SKIP_NOTE_REQUIRED');
  });

  it.each([{ deposit_used: -1 }, { cash_amount: -1 }, { bank_amount: -1 }, { deposit_skip_reason: 'not_given' }])(
    'rejects invalid input %j', async (body) => {
      expect((await pay(body)).status).toBe(400);
      expect(pool.connect).not.toHaveBeenCalled();
    });

  it('locks the customer before it reads the balance and the order', async () => {
    const client = makeClient(0);
    await pay({});
    const sql = client.query.mock.calls.map(([q]) => q);
    const at = (re) => sql.findIndex((q) => re.test(q));
    expect(at(/FROM partners WHERE id = \$1 FOR UPDATE/)).toBeGreaterThan(-1);
    expect(at(/FROM partners WHERE id = \$1 FOR UPDATE/)).toBeLessThan(at(/AS total_deposited/));
    expect(at(/AS total_deposited/)).toBeLessThan(at(/SELECT residual FROM saleorders/));
  });

  it('does not apply the rule to a new deposit', async () => {
    const client = makeClient(5000000);
    const res = await pay({ deposit_type: 'deposit', receipt_number: 'TUKH/2026/00001', allocations: undefined });
    expect(res.status).toBe(201);
    expect(insertedSkip(client)).toEqual([null, null, null]);
  });
});
