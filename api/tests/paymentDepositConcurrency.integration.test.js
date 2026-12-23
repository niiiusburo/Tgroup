// Real PostgreSQL check that two cashiers cannot spend the same deposit (INV-028).
// Run: TEST_DATABASE_URL=postgresql://.../throwaway npx jest tests/paymentDepositConcurrency
// The database MUST be a throwaway: this test drops and creates schema dbo.
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

jest.mock('../src/services/permissionService', () => ({
  resolveEffectivePermissions: jest.fn(async () => ({ effectivePermissions: ['payment.add'], locations: [] })),
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const ORDERS = ['22222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222223'];

(url ? describe : describe.skip)('deposit use with two cashiers at once', () => {
  let pool;
  let app;

  beforeAll(async () => {
    if (!/deposit_first_test/.test(new URL(url).pathname)) throw new Error('TEST_DATABASE_URL must name a deposit_first_test database');
    ({ pool } = require('../src/db'));
    await pool.query(`
      DROP SCHEMA IF EXISTS dbo CASCADE; CREATE SCHEMA dbo;
      CREATE TABLE dbo.partners (id uuid PRIMARY KEY);
      CREATE TABLE dbo.saleorders (id uuid PRIMARY KEY, residual numeric, totalpaid numeric);
      CREATE TABLE dbo.saleorderlines (id uuid, orderid uuid, amountpaid numeric, amountresidual numeric, isdeleted boolean);
      CREATE TABLE dbo.payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid, service_id uuid, amount numeric,
        method text, notes text, created_at timestamp DEFAULT now(), payment_date date, reference_code text, status varchar,
        deposit_used numeric, cash_amount numeric, bank_amount numeric, receipt_number text, deposit_type varchar, payment_category varchar);
      CREATE TABLE dbo.payment_allocations (id uuid DEFAULT gen_random_uuid(), payment_id uuid, invoice_id uuid, dotkham_id uuid, allocated_amount numeric);
    `);
    const migration = fs.readFileSync(path.join(__dirname, '../migrations/074_payment_deposit_skip_reason.sql'), 'utf8');
    await pool.query(migration);
    await pool.query(migration); // re-runnable
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { employeeId: null }; next(); });
    app.use('/api/Payments', require('../src/routes/payments'));
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE dbo.partners, dbo.saleorders, dbo.payments, dbo.payment_allocations');
    await pool.query('INSERT INTO dbo.partners VALUES ($1)', [CUSTOMER_ID]);
    for (const id of ORDERS) await pool.query('INSERT INTO dbo.saleorders VALUES ($1, 1000000, 0)', [id]);
    await pool.query(
      "INSERT INTO dbo.payments (customer_id, amount, method, status, deposit_type, payment_category) VALUES ($1, 1000000, 'cash', 'posted', 'deposit', 'deposit')",
      [CUSTOMER_ID]);
  });

  afterAll(async () => { if (pool) await pool.end(); });

  it('accepts one payment and rejects the other; the balance ends at 0', async () => {
    for (let round = 0; round < 5; round += 1) {
      await pool.query("DELETE FROM dbo.payments WHERE deposit_type IS NULL");
      await pool.query('UPDATE dbo.saleorders SET residual = 1000000');
      const results = await Promise.all(ORDERS.map((orderId) => request(app).post('/api/Payments').send({
        customer_id: CUSTOMER_ID, amount: 1000000, method: 'deposit', deposit_used: 1000000,
        allocations: [{ invoice_id: orderId, allocated_amount: 1000000 }],
      })));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const { rows } = await pool.query("SELECT sum(amount) AS used FROM dbo.payments WHERE method = 'deposit'");
      expect(Number(rows[0].used)).toBe(1000000);
    }
  });

  it('persists the skip reason', async () => {
    const res = await request(app).post('/api/Payments').send({
      customer_id: CUSTOMER_ID, amount: 300000, method: 'cash', cash_amount: 300000,
      deposit_skip_reason: 'other_service',
      allocations: [{ invoice_id: ORDERS[0], allocated_amount: 300000 }],
    });
    expect(res.status).toBe(201);
    const { rows } = await pool.query('SELECT deposit_skip_reason FROM dbo.payments WHERE id = $1', [res.body.id]);
    expect(rows[0].deposit_skip_reason).toBe('other_service');
  });
});
