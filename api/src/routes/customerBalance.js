const express = require('express');
const router = express.Router();
const { query } = require('../db');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { getDepositTotals } = require('./payments/depositRules');
const { resolveInvestorScope } = require('../services/permissionService');

/**
 * GET /api/CustomerBalance/:id
 * Returns deposit and outstanding balance for a customer (dbo.partners)
 * Calculates from payments table if records exist, otherwise returns 0
 */
router.get('/:id', requireAuth, requirePermission('customers.view'), async (req, res) => {
  try {
    const { id } = req.params;

    // Verify customer exists in dbo.partners
    const partner = await query('SELECT id, name FROM dbo.partners WHERE id = $1', [id]);
    if (!partner || partner.length === 0) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Investor scope: membership check
    const investorScope = await resolveInvestorScope(req.user?.employeeId);
    if (investorScope.isInvestor && !investorScope.allowedCustomerIds.includes(id)) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const { totalDeposited, totalUsed, totalRefunded, depositBalance } = await getDepositTotals(query, id);

    // Calculate outstanding balance from uninvoiced saleorders and dotkhams
    let outstandingBalance = 0;
    try {
      const residualResult = await query(`
        SELECT COALESCE(SUM(residual), 0) AS total FROM saleorders WHERE partnerid = $1 AND state != 'cancelled'
        UNION ALL
        SELECT COALESCE(SUM(amountresidual), 0) FROM dotkhams WHERE partnerid = $1 AND state != 'cancelled'
      `, [id]);
      outstandingBalance = residualResult.reduce((sum, row) => sum + parseFloat(row.total || 0), 0);
    } catch {
      // Fallback to 0 if tables/columns missing
    }

    res.json({
      id: partner[0].id,
      name: partner[0].name,
      deposit_balance: depositBalance,
      outstanding_balance: Math.max(0, outstandingBalance),
      total_deposited: totalDeposited,
      total_used: totalUsed,
      total_refunded: totalRefunded,
    });
  } catch (error) {
    console.error('Error fetching customer balance:', error.message);
    res.status(500).json({ error: 'Failed to fetch customer balance' });
  }
});

module.exports = router;
