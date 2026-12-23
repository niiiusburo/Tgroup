/**
 * PaymentForm - Pay-per-service payment recording.
 * Opens from a specific service row (ServiceHistory / OutstandingBalance) with
 * a locked ServicePaymentContext. No service picker, no location picker.
 * Multi-source (wallet + cash + bank) is capped at serviceContext.residual.
 *
 * @crossref:used-in[CustomerProfile.tsx]
 * Deposit first (INV-028): the wallet source is filled automatically. Paying less from
 * the wallet than possible needs a reason, which is saved with the payment.
 *
 * @crossref:uses[ServicePaymentCard, VietQrModal, CurrencyInput, usePaymentDepositBalance, DepositSkipReason, allocatePaymentSources]
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useTimezone } from '@/contexts/TimezoneContext';
import {
  Banknote, Building2, CalendarDays, Check, CheckCircle2, CreditCard,
  DollarSign, FileText, Info, QrCode, Wallet, X } from
'lucide-react';
import { VietQrModal } from './VietQrModal';
import { ServicePaymentCard, type ServicePaymentContext } from './ServicePaymentCard';
import { DepositSkipReason } from './DepositSkipReason';
import { usePaymentDepositBalance } from '@/hooks/usePaymentDepositBalance';
import { ApiError } from '@/lib/api/core';
import type { DepositSkipReasonCode } from '@/lib/api/payments';
import { formatVND } from '@/lib/formatting';
import { CurrencyInput } from '@/components/shared/CurrencyInput';
import { allocatePaymentSources } from '@/lib/allocatePaymentSources';

export interface PaymentSourceBreakdown {
  readonly depositAmount: number;
  readonly cashAmount: number;
  readonly bankAmount: number;
}

export interface PaymentAllocationInput {
  readonly invoiceId?: string;
  readonly dotkhamId?: string;
  readonly allocatedAmount: number;
}

export interface PaymentFormData {
  readonly customerId: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly amount: number;
  readonly method: 'deposit' | 'cash' | 'bank_transfer' | 'mixed';
  readonly locationName: string;
  readonly notes: string;
  readonly paymentDate: string;
  readonly referenceCode?: string;
  readonly sources?: PaymentSourceBreakdown;
  readonly allocations?: PaymentAllocationInput[];
  readonly depositSkipReason?: DepositSkipReasonCode;
  readonly depositSkipNote?: string;
}

interface PaymentFormProps {
  readonly onSubmit: (data: PaymentFormData) => void;
  readonly onClose: () => void;
  readonly serviceContext: ServicePaymentContext;
  readonly defaultCustomerId: string;
  readonly defaultCustomerName: string;
  readonly defaultCustomerPhone?: string;
  readonly outstandingBalance?: number;
  readonly defaultNotes?: string;
  readonly defaultPaymentDate?: string;
  readonly defaultReferenceCode?: string;
  readonly defaultDepositAmount?: number;
  readonly defaultCashAmount?: number;
  readonly defaultBankAmount?: number;
  readonly isEdit?: boolean;
}

export function PaymentForm({
  onSubmit,
  onClose,
  serviceContext,
  defaultCustomerId,
  defaultCustomerName,
  defaultCustomerPhone = '',
  outstandingBalance: externalOutstandingBalance,
  defaultNotes = '',
  defaultPaymentDate,
  defaultReferenceCode = '',
  defaultDepositAmount = 0,
  defaultCashAmount = 0,
  defaultBankAmount = 0,
  isEdit = false
}: PaymentFormProps) {
  const { t } = useTranslation('payment');
  const { balance, status: balanceStatus, reload: reloadBalance } = usePaymentDepositBalance(defaultCustomerId);

  const cap = Math.max(0, serviceContext.residual);
  const availableDeposit = balance.depositBalance;
  const outstandingBalance = externalOutstandingBalance ?? balance.outstandingBalance;

  // null = the cashier has not chosen a deposit amount: use as much deposit as possible.
  const [depositChoice, setDepositChoice] = useState<number | null>(
    isEdit || defaultDepositAmount > 0 ? defaultDepositAmount : null
  );
  const [cashAmount, setCashAmount] = useState(Math.min(cap, Math.max(0, defaultCashAmount)));
  const [bankAmount, setBankAmount] = useState(
    Math.min(cap - Math.min(cap, Math.max(0, defaultCashAmount)), Math.max(0, defaultBankAmount))
  );
  // Typed cash and bank are money received, so the deposit gives way to them.
  const depositAmount = Math.max(
    0, Math.min(depositChoice ?? availableDeposit, availableDeposit, cap - cashAmount - bankAmount)
  );
  const [skipReason, setSkipReason] = useState<DepositSkipReasonCode | null>(null);
  const [skipNote, setSkipNote] = useState('');
  const [notes, setNotes] = useState(defaultNotes);
  const { getToday } = useTimezone();
  const [paymentDate, setPaymentDate] = useState(
    () => defaultPaymentDate ?? getToday()
  );
  const [referenceCode, setReferenceCode] = useState(defaultReferenceCode);
  const [showVietQr, setShowVietQr] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  // The message is at the top of a long form; the save button is at the bottom.
  useEffect(() => {
    if (submitError) errorRef.current?.scrollIntoView?.({ block: 'center' });
  }, [submitError]);

  const handleDepositChange = useCallback((v: number | null) => {
    const deposit = Math.max(0, Math.min(availableDeposit, v ?? 0));
    const next = allocatePaymentSources(cap, { deposit, cash: cashAmount, bank: bankAmount });
    setDepositChoice(next.deposit);
    setCashAmount(next.cash);
    setBankAmount(next.bank);
  }, [availableDeposit, cap, cashAmount, bankAmount]);

  const handleCashChange = useCallback((v: number | null) => {
    const cash = Math.min(cap, Math.max(0, v ?? 0));
    setCashAmount(cash);
    setBankAmount(Math.min(bankAmount, cap - cash));
  }, [cap, bankAmount]);

  const handleBankChange = useCallback((v: number | null) => {
    setBankAmount(Math.min(cap - cashAmount, Math.max(0, v ?? 0)));
  }, [cap, cashAmount]);

  const useMaxDeposit = useCallback(() => {
    setDepositChoice(null);
    setCashAmount(0);
    setBankAmount(0);
  }, []);

  const totalPayment = depositAmount + cashAmount + bankAmount;
  const atCap = cap > 0 && Math.abs(totalPayment - cap) <= 0.01;
  const remaining = Math.max(0, cap - totalPayment);
  const skippedDeposit = isEdit ? 0 : Math.min(availableDeposit, totalPayment) - depositAmount;
  const isSkippingDeposit = skippedDeposit > 0.01;
  const missingSkipReason =
    isSkippingDeposit && (!skipReason || (skipReason === 'other' && !skipNote.trim()));

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (submitDisabled) return;

    let method: PaymentFormData['method'] = 'cash';
    const activeCount = [depositAmount > 0, cashAmount > 0, bankAmount > 0].filter(Boolean).length;
    if (activeCount > 1) method = 'mixed';else
    if (depositAmount > 0) method = 'deposit';else
    if (bankAmount > 0) method = 'bank_transfer';

    const allocation: PaymentAllocationInput =
    serviceContext.recordType === 'saleorder' ?
    { invoiceId: serviceContext.recordId, allocatedAmount: totalPayment } :
    { dotkhamId: serviceContext.recordId, allocatedAmount: totalPayment };

    setIsSaving(true);
    setSubmitError(null);
    try {
      await onSubmit({
        customerId: defaultCustomerId,
        customerName: defaultCustomerName,
        customerPhone: defaultCustomerPhone,
        amount: totalPayment,
        method,
        locationName: serviceContext.locationName,
        notes: notes.trim(),
        paymentDate,
        referenceCode: referenceCode.trim() || undefined,
        sources: { depositAmount, cashAmount, bankAmount },
        allocations: [allocation],
        ...(isSkippingDeposit && skipReason ? {
          depositSkipReason: skipReason,
          depositSkipNote: skipReason === 'other' ? skipNote.trim() : undefined
        } : {})
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'B_DEPOSIT_INSUFFICIENT') {
        // Another cashier used the deposit after this form opened.
        setSubmitError(t('depositFirst.insufficient'));
        reloadBalance();
      } else {
        setSubmitError(error instanceof Error ? error.message : 'Payment failed');
      }
      console.error('Payment save failed:', error);
    } finally {
      setIsSaving(false);
    }
  }

  const submitDisabled =
    isSaving || totalPayment <= 0 || cap <= 0 || balanceStatus !== 'ready' || missingSkipReason;

  return (
    <div className="modal-container">
      {/* animate: backdrop fade-in coordinated with modal zoom-in — total ≤250ms */}
      <div className="absolute inset-0 bg-black/40 animate-in fade-in duration-200" onClick={onClose} />
      <div className="payment-ipad-modal modal-content animate-in zoom-in-95 duration-200 max-w-2xl">
        <div className="modal-header relative px-4 py-4 bg-primary sm:px-6 sm:py-5">
          <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHZpZXdCb3g9IjAgMCA2MCA2MCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48ZyBmaWxsPSJub25lIiBmaWxsLXJ1bGU9ImV2ZW5vZGQiPjxnIGZpbGw9IiNmZmZmZmYiIGZpbGwtb3BhY2l0eT0iMC4xIj48Y2lyY2xlIGN4PSIzMCIgY3k9IjMwIiByPSIyIi8+PC9nPjwvZz48L3N2Zz4=')] opacity-50" />
          <div className="relative flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="shrink-0 p-2 bg-white/20 rounded-xl">
                <CreditCard className="w-5 h-5 text-white" />
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-bold leading-snug text-white sm:text-xl">
                  {isEdit ? t("chnhSaThanhTon") : t("ghiNhnThanhTon")}
                </h2>
                <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-orange-100 sm:text-sm">
                  {serviceContext.recordName} — {defaultCustomerName}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 min-w-11 shrink-0 p-2 rounded-xl bg-white/20 hover:bg-white/30 transition-colors"
              aria-label={t('close')}>
              
              <X className="w-5 h-5 text-white" />
            </button>
          </div>
        </div>

          <form onSubmit={handleSubmit} className="payment-ipad-form modal-body px-4 py-5 space-y-5 sm:px-6 sm:py-6">
          {submitError && (
            <div ref={errorRef} role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">
              {submitError}
            </div>
          )}
          {balanceStatus === 'error' &&
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">
              <span>{t('depositFirst.balanceError')}</span>
              <button type="button" onClick={reloadBalance} className="min-h-9 px-3 py-1 font-medium bg-white border border-red-200 rounded-lg hover:bg-red-100 transition-colors">
                {t('depositFirst.retry')}
              </button>
            </div>
          }
          <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
            <div className="bg-emerald-50 rounded-xl p-3 border border-emerald-100">
              <p className="text-xs text-emerald-600 mb-0.5">{t('sDVDeposit')}</p>
              <p className="break-words text-base font-bold text-emerald-700 tabular-nums sm:text-lg">{balanceStatus === 'ready' ? formatVND(availableDeposit) : '…'}</p>
            </div>
            <div className="bg-red-50 rounded-xl p-3 border border-red-100">
              <p className="text-xs text-red-600 mb-0.5">{t('cnNOutstanding')}</p>
              <p className="break-words text-base font-bold text-red-700 tabular-nums sm:text-lg">{formatVND(outstandingBalance)}</p>
            </div>
          </div>

          <ServicePaymentCard ctx={serviceContext} />

          <div>
            <div className="flex flex-col gap-2 mb-3 min-[380px]:flex-row min-[380px]:items-center min-[380px]:justify-between">
              <div className="flex items-center gap-2">
                <label className="text-sm font-medium text-gray-700">
                  {t('ngunThanhTon')}
                </label>
                <span className="flex items-center gap-1 text-xs text-blue-500">
                  <Info className="w-3 h-3" />
                  {formatVND(cap)}
                </span>
              </div>
              {/* animate: key-driven crossfade between "Còn lại" and "Đã đủ" states */}
              {remaining > 0 ?
                <span key="remaining" className="text-xs text-gray-500 animate-in fade-in duration-200">
                  {t('cnLi')} <span className="font-semibold text-gray-700 tabular-nums">{formatVND(remaining)}</span>
                </span> :

              <span key="full" className="text-xs font-semibold text-emerald-600 animate-in fade-in duration-200">{t('fullyPaid')}</span>
              }
            </div>

            <div className="space-y-3">
              {/* Deposit source row */}
              <div
                className={`rounded-xl border-2 p-4 transition-all duration-200 ${
                depositAmount > 0 ? 'border-emerald-300 bg-emerald-50/50' : 'border-gray-200 bg-white'}`
                }>
                
                <div className="flex flex-col gap-2 mb-2 min-[380px]:flex-row min-[380px]:items-center min-[380px]:justify-between">
                  <div className="flex min-w-0 items-center gap-2">
                    {/* animate: icon container scale-in + color shift on activation */}
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center transition-all duration-200 ${
                      depositAmount > 0 ? 'bg-emerald-100 scale-105' : 'bg-gray-100 scale-100'}`
                      }>
                      
                      <Wallet className={`w-4 h-4 transition-colors duration-200 ${depositAmount > 0 ? 'text-emerald-600' : 'text-gray-400'}`} />
                    </div>
                    <div className="min-w-0">
                      <span className="text-sm font-medium text-gray-700">{t('fromWallet')}</span>
                      {/* polish: gray-400 → gray-500 for legibility */}
                      <span className="ml-0 block break-words text-xs text-gray-500 min-[380px]:ml-2 min-[380px]:inline">{t('sn')} {balanceStatus === 'ready' ? formatVND(availableDeposit) : '…'}</span>
                    </div>
                  </div>
                  {/* polish: title tooltip when cap=0 so disabled state explains itself */}
                  <button
                    type="button"
                    onClick={useMaxDeposit}
                    disabled={availableDeposit <= 0 || cap <= 0}
                    title={cap <= 0 ? t("sDTiAT") : undefined}
                    className="min-h-9 px-2 py-1 text-xs font-medium text-emerald-600 bg-emerald-100 rounded-lg hover:bg-emerald-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                    {t('dngTtC')}

                  </button>
                </div>
                <CurrencyInput
                  value={depositAmount || null}
                  onChange={handleDepositChange}
                  disabled={balanceStatus !== 'ready'}
                  placeholder="0" />
                
              </div>

              {/* Cash source row */}
              <div
                className={`rounded-xl border-2 p-4 transition-all duration-200 ${
                cashAmount > 0 ? 'border-amber-300 bg-amber-50/50' : 'border-gray-200 bg-white'}`
                }>
                
                <div className="flex items-center gap-2 mb-2">
                  {/* animate: icon container scale-in + color shift on activation */}
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center transition-all duration-200 ${
                    cashAmount > 0 ? 'bg-amber-100 scale-105' : 'bg-gray-100 scale-100'}`
                    }>
                    
                    <Banknote className={`w-4 h-4 transition-colors duration-200 ${cashAmount > 0 ? 'text-amber-600' : 'text-gray-400'}`} />
                  </div>
                  <span className="text-sm font-medium text-gray-700">{t('cash')}</span>
                </div>
                <CurrencyInput
                  value={cashAmount || null}
                  onChange={handleCashChange}
                  placeholder="0" />
                
              </div>

              {/* Bank transfer source row */}
              <div
                className={`rounded-xl border-2 p-4 transition-all duration-200 ${
                bankAmount > 0 ? 'border-blue-300 bg-blue-50/50' : 'border-gray-200 bg-white'}`
                }>
                
                <div className="flex flex-col gap-2 mb-2 min-[380px]:flex-row min-[380px]:items-center min-[380px]:justify-between">
                  <div className="flex items-center gap-2">
                    {/* animate: icon container scale-in + color shift on activation */}
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center transition-all duration-200 ${
                      bankAmount > 0 ? 'bg-blue-100 scale-105' : 'bg-gray-100 scale-100'}`
                      }>
                      
                      <Building2 className={`w-4 h-4 transition-colors duration-200 ${bankAmount > 0 ? 'text-blue-600' : 'text-gray-400'}`} />
                    </div>
                    <span className="text-sm font-medium text-gray-700">{t('bank')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowVietQr(true)}
                    className="flex min-h-9 items-center justify-center gap-1 px-2 py-1 text-xs font-medium text-blue-600 bg-blue-100 rounded-lg hover:bg-blue-200 transition-colors">
                    {t('generateQR')}
                    <QrCode className="w-3.5 h-3.5" />

                  </button>
                </div>
                <CurrencyInput
                  value={bankAmount || null}
                  onChange={handleBankChange}
                  placeholder="0" />
                
              </div>
            </div>

            {isSkippingDeposit &&
            <DepositSkipReason
              skippedAmount={skippedDeposit}
              reason={skipReason}
              note={skipNote}
              onReasonChange={setSkipReason}
              onNoteChange={setSkipNote} />
            }

            {/* Total summary panel */}
            <div
              className={`mt-4 rounded-xl p-4 border-2 transition-all duration-200 ${
              totalPayment > 0 ? 'border-orange-300 bg-orange-50' : 'border-gray-200 bg-gray-50'}`
              }>
              
              <div className="flex flex-col gap-2 min-[380px]:flex-row min-[380px]:items-center min-[380px]:justify-between">
                <div className="flex items-center gap-2">
                  <DollarSign className="w-5 h-5 text-orange-500" />
                  <span className="text-sm font-semibold text-gray-700">{t('tngThanhTon')}</span>
                </div>
                {/* animate: tabular-nums for stable width; transition-colors only on money figure */}
                <span className="break-words text-xl font-bold text-orange-600 tabular-nums transition-colors duration-150 sm:text-2xl">
                  {formatVND(totalPayment)}
                </span>
              </div>
              {totalPayment > 0 &&
              <div className="mt-2 pt-2 border-t border-orange-200 space-y-1">
                  {depositAmount > 0 &&
                <div className="flex justify-between text-xs">
                      <span className="text-emerald-600">{t('fromWallet')}</span>
                      {/* polish: tabular-nums so breakdown amounts column-align */}
                      <span className="font-medium tabular-nums">{formatVND(depositAmount)}</span>
                    </div>
                }
                  {cashAmount > 0 &&
                <div className="flex justify-between text-xs">
                      <span className="text-amber-600">{t('cash')}</span>
                      <span className="font-medium tabular-nums">{formatVND(cashAmount)}</span>
                    </div>
                }
                  {bankAmount > 0 &&
                <div className="flex justify-between text-xs">
                      <span className="text-blue-600">{t('bank')}</span>
                      <span className="font-medium tabular-nums">{formatVND(bankAmount)}</span>
                    </div>
                }
                </div>
              }
              {/* animate: one-time slide-in-from-bottom so the message is noticed on first appearance.
                    polish: CheckCircle2 replaces AlertCircle — reaching cap is a positive confirmation,
                    not a warning; keeps emerald color consistent with success semantics. */}
              {atCap &&
              <div className="flex items-center gap-1 mt-2 text-xs text-emerald-600 animate-in fade-in slide-in-from-bottom-1 duration-300">
                  <CheckCircle2 className="w-3 h-3" />
                  {t('fullyPaid')}
              </div>
              }
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5 flex items-center gap-2">
              <CalendarDays className="w-3.5 h-3.5" />
              {t('ngyThanhTon')}
            </label>
            <input
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              className="w-full px-4 py-3 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/15 focus:border-primary transition-all text-sm" />
            
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5 flex items-center gap-2">
              <FileText className="w-3.5 h-3.5" />
              {t('mThamChiuGhiChNhanh')}
            </label>
            <input
              type="text"
              value={referenceCode}
              onChange={(e) => setReferenceCode(e.target.value)}
              placeholder={t('referenceOptional')}
              className="w-full px-4 py-3 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/15 focus:border-primary transition-all text-sm" />
            
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5 flex items-center gap-2">
              <FileText className="w-3.5 h-3.5" />
              {t('notes')}
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t('enterNotePlaceholder')}
              rows={2}
              className="w-full px-4 py-3 bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/15 focus:border-primary transition-all text-sm resize-none" />
            
          </div>
          {/* Footer inside form so Enter key submits and type="submit" works natively */}
          <div className="modal-footer px-4 py-4 bg-gray-50 border-t border-gray-100 flex flex-col-reverse justify-end gap-2 -mx-4 -mb-5 mt-4 sm:-mx-6 sm:-mb-6 sm:flex-row sm:gap-3 sm:px-6 sm:py-5">
            {missingSkipReason &&
            <p role="status" className="self-center text-sm font-medium text-amber-800 sm:mr-auto">
                {t('depositFirst.reasonNeeded')}
              </p>
            }
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 px-5 py-2.5 text-sm font-medium text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 transition-all"
            >
              {t('cancelBtn')}
            </button>
            <button
              type="submit"
              disabled={submitDisabled}
              className="flex min-h-11 items-center justify-center gap-2 px-6 py-2.5 text-sm font-medium text-white bg-primary rounded-xl hover:bg-primary-dark active:scale-[0.98] transition-all shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Check className="w-4 h-4" />
              {isEdit ? t('luThayI') : t('ghiNhnThanhTon')}
              {totalPayment > 0 ? ` ${formatVND(totalPayment)}` : ''}
            </button>
          </div>
        </form>

        <VietQrModal
          open={showVietQr}
          onClose={() => setShowVietQr(false)}
          defaultAmount={bankAmount > 0 ? bankAmount : undefined}
          customerName={defaultCustomerName}
          customerPhone={defaultCustomerPhone}
        />
      </div>
    </div>
  );

}
