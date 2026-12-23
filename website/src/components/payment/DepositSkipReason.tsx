/**
 * DepositSkipReason - Asks why the available deposit is not used for this payment.
 *
 * @crossref:used-in[PaymentForm]
 */

import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { formatVND } from '@/lib/formatting';
import { DEPOSIT_SKIP_REASONS, type DepositSkipReasonCode } from '@/lib/api/payments';

interface DepositSkipReasonProps {
  readonly skippedAmount: number;
  readonly reason: DepositSkipReasonCode | null;
  readonly note: string;
  readonly onReasonChange: (reason: DepositSkipReasonCode) => void;
  readonly onNoteChange: (note: string) => void;
}

export function DepositSkipReason({ skippedAmount, reason, note, onReasonChange, onNoteChange }: DepositSkipReasonProps) {
  const { t } = useTranslation('payment');

  return (
    <fieldset className="mt-3 rounded-xl border-2 border-amber-300 bg-amber-50 p-4">
      <legend className="sr-only">{t('depositFirst.reasonLabel')}</legend>
      <p className="flex items-start gap-2 text-sm font-medium text-amber-800">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t('depositFirst.skipped', { amount: formatVND(skippedAmount) })}</span>
      </p>
      <div className="mt-3 grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
        {DEPOSIT_SKIP_REASONS.map((code) =>
          <label
            key={code}
            className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
            reason === code ? 'border-amber-500 bg-white font-medium text-amber-900' : 'border-amber-200 bg-white/60 text-gray-700 hover:bg-white'}`
            }>
            <input
              type="radio"
              name="deposit-skip-reason"
              value={code}
              checked={reason === code}
              onChange={() => onReasonChange(code)}
              className="accent-amber-600" />
            {t(`depositFirst.reasons.${code}`)}
          </label>
        )}
      </div>
      {reason === 'other' &&
      <input
        type="text"
        value={note}
        maxLength={500}
        onChange={(e) => onNoteChange(e.target.value)}
        aria-label={t('depositFirst.notePlaceholder')}
        placeholder={t('depositFirst.notePlaceholder')}
        className="mt-2 w-full rounded-lg border border-amber-200 bg-white px-3 py-2.5 text-sm focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-200" />
      }
    </fieldset>
  );
}
