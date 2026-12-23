const { rowsFrom } = require("./helpers");

const TOLERANCE = 0.01;
const REASON_NOT_GIVEN = "not_given";

// Single source for the customer deposit balance; GET /api/CustomerBalance/:id uses it too.
// Payments with allocations are excluded so invoice payments never count as deposits.
const DEPOSIT_TOTALS_SQL = `
  SELECT
    COALESCE(SUM(CASE WHEN deposit_type = 'deposit' OR (
      deposit_type IS NULL AND method IN ('cash', 'bank', 'bank_transfer')
      AND service_id IS NULL AND (deposit_used IS NULL OR deposit_used = 0) AND amount > 0
      AND NOT EXISTS (SELECT 1 FROM payment_allocations pa WHERE pa.payment_id = payments.id)
    ) THEN amount ELSE 0 END), 0) AS total_deposited,
    COALESCE(SUM(
      CASE
        WHEN method = 'deposit' THEN amount
        ELSE COALESCE(deposit_used, 0)
      END
    ), 0) AS total_used,
    COALESCE(SUM(CASE WHEN deposit_type = 'refund' OR amount < 0 THEN ABS(amount) ELSE 0 END), 0) AS total_refunded
  FROM payments
  WHERE customer_id = $1 AND status != 'voided'
`;

async function getDepositTotals(queryable, customerId) {
  const [row] = await rowsFrom(queryable, DEPOSIT_TOTALS_SQL, [customerId]);
  const totalDeposited = parseFloat(row?.total_deposited || 0);
  const totalUsed = parseFloat(row?.total_used || 0);
  const totalRefunded = parseFloat(row?.total_refunded || 0);
  return {
    totalDeposited,
    totalUsed,
    totalRefunded,
    depositBalance: Math.max(0, totalDeposited - totalUsed - totalRefunded),
  };
}

/**
 * INV-028: a treatment payment uses the customer's deposit first. Must run inside the
 * payment transaction: the customer row lock makes a second cashier wait and then see
 * the reduced balance.
 *
 * Returns { error } to reject, or { skip } to store with the payment (skip is null when
 * the available deposit is fully used). A missing reason is stored as "not_given" and not
 * rejected, so browser tabs still running the previous website version keep working.
 */
async function applyDepositFirstRule(client, { customerId, amount, method, depositUsed, skipReason, skipNote }) {
  await client.query("SELECT id FROM partners WHERE id = $1 FOR UPDATE", [customerId]);
  const { depositBalance } = await getDepositTotals(client, customerId);

  const total = parseFloat(amount);
  // Same meaning as the balance formula: method "deposit" spends the whole amount.
  const used = method === "deposit" ? total : parseFloat(depositUsed || 0);

  if (used > depositBalance + TOLERANCE) {
    return {
      error: {
        status: 409,
        body: { error: { code: "B_DEPOSIT_INSUFFICIENT", field: "deposit_used", message: "Deposit balance is not enough" } },
      },
    };
  }

  const skipped = Math.min(depositBalance, total) - used;
  if (skipped <= TOLERANCE) return { skip: null };

  const note = (skipNote || "").trim() || null;
  if (skipReason === "other" && !note) {
    return {
      error: {
        status: 400,
        body: { error: { code: "U_DEPOSIT_SKIP_NOTE_REQUIRED", field: "deposit_skip_note", message: "A note is required for this deposit skip reason" } },
      },
    };
  }
  return { skip: { reason: skipReason || REASON_NOT_GIVEN, note } };
}

module.exports = { applyDepositFirstRule, getDepositTotals };
