import { useCallback, useEffect, useState } from 'react';
import { fetchCustomerBalance } from '@/lib/api';

export type DepositBalanceStatus = 'loading' | 'ready' | 'error';

interface PaymentDepositBalance {
  readonly depositBalance: number;
  readonly outstandingBalance: number;
}

const EMPTY_BALANCE: PaymentDepositBalance = { depositBalance: 0, outstandingBalance: 0 };

export interface UsePaymentDepositBalanceResult {
  readonly balance: PaymentDepositBalance;
  readonly status: DepositBalanceStatus;
  readonly reload: () => void;
}

/**
 * Current deposit balance for the payment form. Always read when the form opens, because
 * the profile balance can be old. A failed read is an error, never a balance of 0:
 * showing 0 would make the cashier take cash although the customer has a deposit.
 */
export function usePaymentDepositBalance(customerId: string): UsePaymentDepositBalanceResult {
  const [balance, setBalance] = useState<PaymentDepositBalance>(EMPTY_BALANCE);
  const [status, setStatus] = useState<DepositBalanceStatus>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    setStatus('loading');
    fetchCustomerBalance(customerId)
      .then((next) => {
        if (!isCurrent) return;
        setBalance(next);
        setStatus('ready');
      })
      .catch((error: unknown) => {
        if (!isCurrent) return;
        console.error('Deposit balance load failed:', error);
        setBalance(EMPTY_BALANCE);
        setStatus('error');
      });
    return () => { isCurrent = false; };
  }, [customerId, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  return { balance, status, reload };
}
