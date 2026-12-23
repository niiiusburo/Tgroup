"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PaymentUpdateSchema = exports.PaymentCreateSchema = exports.PaymentBaseSchema = void 0;
// contracts/payment.ts
const zod_1 = require("zod");
exports.PaymentBaseSchema = zod_1.z.object({
    id: zod_1.z.string().uuid().optional(),
    customer_id: zod_1.z.string().uuid(),
    service_id: zod_1.z.string().uuid().optional().nullable(),
    amount: zod_1.z.coerce.number().positive(),
    // Keep this aligned with frontend payment types, report/export grouping, and
    // allocation behavior before adding any new live method.
    method: zod_1.z.enum(["cash", "bank_transfer", "deposit", "mixed"]),
    notes: zod_1.z.string().optional().nullable(),
    payment_date: zod_1.z.string().optional().nullable(),
    reference_code: zod_1.z.string().optional().nullable(),
    status: zod_1.z.enum(["posted", "voided"]).optional().nullable(),
    deposit_used: zod_1.z.coerce.number().min(0).optional().nullable(),
    cash_amount: zod_1.z.coerce.number().min(0).optional().nullable(),
    bank_amount: zod_1.z.coerce.number().min(0).optional().nullable(),
    deposit_type: zod_1.z.enum(["deposit", "refund", "usage"]).optional().nullable(),
    // Why an available deposit was not used first (INV-028).
    deposit_skip_reason: zod_1.z.enum(["other_service", "customer_request", "refund_pending", "other"]).optional().nullable(),
    deposit_skip_note: zod_1.z.string().max(500).optional().nullable(),
    receipt_number: zod_1.z.string().optional().nullable(),
    allocations: zod_1.z.array(zod_1.z.object({
        invoice_id: zod_1.z.string().uuid().optional(),
        dotkham_id: zod_1.z.string().uuid().optional(),
        allocated_amount: zod_1.z.coerce.number().optional(),
    })).optional().nullable(),
});
exports.PaymentCreateSchema = exports.PaymentBaseSchema.omit({ id: true });
exports.PaymentUpdateSchema = exports.PaymentBaseSchema.partial().omit({ id: true });
