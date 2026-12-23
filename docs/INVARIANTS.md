# TGroup Clinic — Global Invariants

> Truths that must never break regardless of which module is edited. Each invariant has an ID so PRs can cite them.
> If your change violates an invariant, either abandon the change or supersede the invariant via an ADR with explicit approval.

## How to Use This File

- Every PR touching money, auth, data consistency, or contracts MUST cite the invariants it preserves or intentionally modifies.
- Invariant IDs are permanent. If an invariant is superseded, mark it `SUPERSEDED by ADR-NNNN` and append the new invariant with the next ID.
- Violations found in production become new invariants with IDs in the `INC` (Incident) series.

---

## Data & Schema Invariants

### INV-001 — Partners SMI Identity Uniqueness
**Rule:** `dbo.partners.id` (UUID) is the sole durable identity key for every person. `ref`, `phone`, and `email` are operational but not guaranteed unique. No code may assume phone or email is a unique lookup key.
**Rationale:** Real-world duplicates exist (families sharing phones, migrated refs colliding).
**Enforced by:** Frontend selectors always pass `partnerId`; backend FKs use `partners.id`.
**Cite when:** Changing partner lookup, customer create/edit, or import logic.

### INV-002 — Appointment Name Auto-Generation
**Rule:** Appointment names follow the pattern `AP<6-digit-sequence>` and are generated exclusively by the backend. Frontend never writes `name`. The sequence is `MAX(CAST(SUBSTRING(name FROM 3) AS INTEGER)) + 1` per insert.
**Rationale:** Prevents collisions and ensures audit traceability.
**Enforced by:** `api/src/routes/appointments.js` CREATE path.
**Cite when:** Editing appointment creation, migration scripts, or sequence logic.

### INV-003 — Payment Residual Non-Negative
**Rule:** `saleorders.residual` must never be negative. Allocation logic must reject any payment that would drive residual below `0` (with `0.01` tolerance).
**Rationale:** Negative residuals imply the clinic owes the patient money on a closed invoice.
**Enforced by:** `validateAllocationResidual()` in `api/src/routes/payments/helpers.js` + `GREATEST(0, residual - amount)` SQL update.
**Cite when:** Changing payment allocation, refund, void, or import logic.

### INV-004 — Deposit Category Heuristic Stability
**Rule:** If a payment has `method !== 'deposit'` and `method !== 'mixed'`, has no `service_id`, has no `deposit_used`, and has no allocations, it MUST be classified as `payment_category = 'deposit'` and `deposit_type = 'deposit'`.
**Rationale:** This heuristic is the primary way deposits are identified in the absence of explicit flags. Changing it retroactively reclassifies historical payments.
**Enforced by:** `api/src/routes/payments.js` POST handler.
**Cite when:** Changing payment create logic, `PaymentCreateSchema`, or deposit detection.

### INV-005 — Face Embedding Dimension Lock
**Rule:** When `FACE_RECOGNITION_PROVIDER=local`, face embeddings must remain 128-dimensional vectors (SFace model). Changing the model or dimension requires re-registering all locally stored faces.
**Rationale:** Mismatched dimensions break the distance calculation and recognition accuracy. CompreFace mode stores examples in CompreFace instead of TGClinic embedding rows.
**Enforced by:** `face-service` Python code (OpenCV SFace), `dbo.customer_face_embeddings` schema, and `FACE_RECOGNITION_PROVIDER` routing.
**Cite when:** Updating face-service dependencies, model weights, embedding storage, or the Face ID provider boundary.

### INV-006 — Search Accent-Insensitivity
**Rule:** Every user-facing search bar must match Vietnamese strings regardless of diacritics. Staff typing `Nguyen` must match `NGUYỄN`.
**Rationale:** Operational staff often type without accents on mobile or English keyboards.
**Enforced by:** Frontend `normalizeText()` helper; backend SQL using accent-stripped comparisons.
**Cite when:** Adding any new search field, filter, or picker.

---

## Auth & Permission Invariants

### INV-007 — JWT Secret Runtime Requirement
**Rule:** The API process MUST exit with FATAL error if `JWT_SECRET` is missing at startup. It must not start in a degraded state.
**Rationale:** Starting without JWT_SECRET would allow token forgery or break all authenticated routes.
**Enforced by:** `api/src/server.js` top-level `if (!process.env.JWT_SECRET) { process.exit(1) }`.
**Cite when:** Changing startup logic, env validation, or container orchestration.

### INV-008 — Effective Permission Resolution Consistency
**Rule:** `api/src/middleware/auth.js` and `api/src/routes/auth.js` MUST use the SAME shared `resolveEffectivePermissions()` function from `api/src/services/permissionService.js`. No inline duplication of permission logic is permitted.
**Rationale:** Past duplication caused middleware to reject tokens that the login endpoint accepted.
**Enforced by:** Code review + `ARCHITECTURE.md` §6.
**Cite when:** Editing auth middleware, login, or permission resolution.

### INV-021 — Investor Same-Portal Customer Scope
**Rule:** Investor users are normal portal staff sessions with the `investor` permission group. They must never use a separate investor app shell, token, auth context, or `/api/investor/*` API. Every customer-derived backend read, report, and export reachable by an investor must restrict rows to `dbo.investor_clients.is_visible = true` for that investor and fail closed when no allowlist exists. The scope resolver must preserve both same-portal key shapes: `investor_clients.investor_id = partners.id` and the already-deployed NK/NK2 successor shape where `investor_clients.investor_id = investor_accounts.id`.
**Rationale:** Investors should see only admin-approved clients while preserving one portal and one permission system.
**Enforced by:** `resolveInvestorScope()` in `api/src/services/permissionService.js`, route-level customer scope filters, `api/src/services/__tests__/permissionService.test.js`, `api/tests/authInvestorLogin.test.js`, `api/tests/investorIdorScoping.test.js`, `api/tests/investorScopeRoutePermissions.test.js`, and `api/tests/investorVisibilityCompatibility.test.js`.
**Cite when:** Editing investor auth, customer reads, reports, exports, appointments, payments, service cards, or permission seeds.

### INV-009 — Location Scope Frontend-Only Filter
**Rule:** Backend list routes generally do NOT enforce location scope. The frontend `LocationContext` is responsible for filtering by `companyid`. Reporting and export routes that explicitly document server-side location scope must enforce it before SQL runs for explicit branch IDs. The employee revenue export (`report-sales-employees`) intentionally treats `companyId=all` as full extraction for accounts with `reports.export`; investor customer allowlists still apply after that branch choice.
**Rationale:** Backend location scoping was historically inconsistent; frontend filtering is the current operational contract for ordinary lists, while financial/report exports require documented branch behavior because downloaded workbooks can bypass UI filters.
**Enforced by:** Most `api/src/routes/*.js` list handlers lack location scoping SQL; report/export enforcement is covered by `api/src/routes/reports/__tests__/locationScope.test.js`, `api/src/services/exports/__tests__/legacyFlatReportsExport.test.js`, and `api/src/services/exports/__tests__/reportSalesEmployeesExport.test.js`.
**Cite when:** Adding backend list routes, changing `LocationContext`, implementing multi-location features, or changing report/export location scope.

---

## Money & Payment Invariants

### INV-010 — Payment Allocation Immutability
**Rule:** Once a payment allocation row is created in `dbo.payment_allocations`, the API does NOT support updating or deleting it via a PATCH/PUT on the payment. Changing a payment's `amount` does NOT recalculate allocations.
**Rationale:** Prevents race conditions and audit drift. Corrections require void + new payment.
**Enforced by:** `api/src/routes/payments.js` (no allocation update path).
**Cite when:** Editing payment update, refund, or void logic.

### INV-011 — Receipt Number Year Reset
**Rule:** Deposit receipt numbers (`TUKH/YYYY/NNNNN`) reset the sequential counter each calendar year.
**Rationale:** Matches Vietnamese accounting practice for receipt books.
**Enforced by:** `generateReceiptNumber("TUKH", client)` using `EXTRACT(YEAR FROM ...)` partition.
**Cite when:** Changing receipt generation, fiscal year logic, or accounting exports.

### INV-012 — Over-Allocation Rejection
**Rule:** A payment allocation MUST be rejected if `allocated_amount > invoice.residual + 0.01`.
**Rationale:** Prevents paying more than the outstanding balance on any single invoice.
**Enforced by:** `validateAllocationResidual()` in `api/src/routes/payments/helpers.js`.
**Cite when:** Changing allocation math, tolerance values, or payment create validation.

### INV-023 — Historical Customer-Source Attribution Stability
**Rule:** Customer-source taxonomy changes MUST NOT bulk rewrite `partners.sourceid` or `saleorders.sourceid` for already-recorded activity. A historical correction must be record-scoped from a verified earlier source and include an exact manifest, backup, transaction rollback, and explicit production-data confirmation.
**Rationale:** Revenue exports prefer the sale-order source and can fall back to the customer source. Rewriting either reference makes a closed reporting period change even when staff did not edit its visits.
**Guarded by:** `api/tests/customerSourceMigrationArchiveGuard.test.js` prevents the five known destructive scripts from re-entering runnable SQL discovery. The broader rule is documented and depends on the production mutation confirmation gate for future repair scripts.
**Cite when:** Editing customer-source migrations, `partners.sourceid`, `saleorders.sourceid`, source imports, or source-based reports/exports.

### INV-024 — Historical Customer-Source Lookup Retention
**Rule:** An inactive customer source MUST NOT be offered or accepted for new order attribution. An existing order MAY retain its exact inactive source during unrelated edits, and a customer-source lookup MUST NOT be deleted while any `partners` or `saleorders` row references it.
**Rationale:** Historical lookup rows are needed to render closed-period attribution. Reusing them creates new ambiguous data; deleting them breaks existing report labels.
**Enforced by:** `ServiceForm`, transaction-scoped lookup locks in `getCustomerSourceSelectionError()` and CustomerSources update/delete, validated `ON DELETE RESTRICT` foreign keys from `partners.sourceid` and `saleorders.sourceid`, and the reference-aware `DELETE /api/CustomerSources/:id` guard. Covered by `dbTransaction.test.js`, `customerSourceIntegrity.test.js`, `customerSourceReferenceMigration.test.js`, and `useSettings.customer-sources.test.tsx`.
**Cite when:** Changing customer-source selectors, source CRUD, sale-order create/update, or historical attribution handling.

### INV-025 — Partial Partner Update Omission Safety
**Rule:** `PUT /api/Partners/:id` MUST leave every omitted field unchanged. An explicitly submitted empty writable UUID string MAY clear that field by normalizing to `null`, but the handler MUST NOT materialize an omitted UUID field as `null`. `partners.sourceid` is read-only on normal Partner POST/PUT: create rejects non-null source input, update rejects changed or cleared source input, and an explicitly repeated current value is ignored for compatibility.
**Rationale:** Customer forms submit partial edits. Treating absence as a clear operation can silently remove assignments such as `partners.sourceid`, changing customer attribution and report fallback values during an unrelated edit.
**Enforced by:** `createPartner()` and `updatePartner()` return `PARTNER_SOURCE_READ_ONLY` at the normal mutation boundary; `updatePartner()` preserves undefined writable UUID fields before building its dynamic `UPDATE`. API tests cover source create/change/clear rejection, repeated-source compatibility, omitted-source preservation, and explicit empty-string clearing for a writable non-source UUID. `useCustomers` omits source from frontend create/update payloads.
**Cite when:** Changing partner/customer update payloads, UUID normalization, or dynamic partner SQL updates.

### INV-026 — Calendar And Report 3-Month Lookback
**Rule:** Calendar views, calendar appointment list queries, date-scoped report endpoints, and calendar/report Excel exports MUST NOT return or display history older than 3 calendar months before Vietnam today (`Asia/Ho_Chi_Minh`). The UI clamps navigation and date pickers; the API rejects `LOOKBACK_EXCEEDED` (reports) or `400 LOOKBACK_EXCEEDED` (appointments with `dateFrom`/`dateTo`). Empty export `dateFrom` is clamped to the earliest allowed date. Customer profile and undated appointment lists are out of this rule.
**Rationale:** Live NK/NK2 currently allow All-time reports from 2000-01-01 and unbounded calendar back-navigation, which over-fetches and exposes unbounded history.
**Enforced by:** `getEarliestLookbackDate()` in `api/src/lib/dateUtils.js` and `website/src/lib/dateUtils.ts`; `rejectInvalidReportWindow()`; appointment `listAppointments`; export `sanitizeFilters` for `appointments`, `revenue-flat`, `deposit-flat`, and `report-sales-employees`.
**Cite when:** Changing calendar navigation, report date filters, or operational export date windows.

---

## Integration Invariants

### INV-013 — Hosoonline Image Proxy Required
**Rule:** All Hosoonline health-checkup images MUST be proxied through TGClinic (`/api/ExternalCheckups/...`) and never served directly to the browser from `hosoonline.com`.
**Rationale:** Direct image URLs require Hosoonline session cookies that the browser does not possess.
**Enforced by:** `api/src/routes/externalCheckups.js` and frontend `AuthenticatedCheckupImage` component.
**Cite when:** Changing external checkups routes, image display components, or CDN caching.

### INV-014 — Compreface Optional Startup
**Rule:** The core app MUST start successfully even if the configured Face ID provider is down. Face-recognition features may degrade but must not block unrelated workflows.
**Rationale:** Face ID providers are optional operational dependencies; clinics may run without CompreFace or the local face-service.
**Enforced by:** `api/src/server.js` health check reports `faceService: false` on failure and includes `faceProvider`; frontend handles missing face data gracefully.
**Cite when:** Changing face-service or CompreFace startup dependencies, health checks, provider routing, or Docker Compose.

---

## UI & Behavior Invariants

### INV-015 — Expandable Text Overflow Rule
**Rule:** Any user-visible text that may exceed its container MUST use runtime overflow detection (`scrollHeight > clientHeight`) with an inline expand/collapse toggle. Browser-native `title` alone is unacceptable.
**Rationale:** Staff need fast inline access to full text without slow unstyled tooltips.
**Enforced by:** `website/src/components/shared/ExpandableText.tsx` and `TruncatedCell`.
**Cite when:** Adding new table columns, cards, or any bounded text container.

### INV-016 — i18n Dual-Language Requirement
**Rule:** Every new user-visible text string MUST have both English and Vietnamese i18n keys before merge. Hardcoded English labels on Vietnamese operational pages are forbidden.
**Rationale:** The app operates in Vietnamese clinics; English is secondary. Mixed languages look unprofessional.
**Enforced by:** Code review + `website/src/i18n/` namespace files.
**Cite when:** Adding UI copy, error messages, labels, or toast text.

### INV-017 — Dense List Internal Scroll
**Rule:** Any list that can grow beyond one viewport (appointments, payments, services, reports, feedback) MUST keep headers/filters/actions visible and scroll the row body internally. Unbounded page growth is forbidden.
**Rationale:** Staff use these surfaces repeatedly; losing the header or action bar forces excessive scrolling.
**Enforced by:** `website/design.md` and `BEHAVIOR.md` §5.
**Cite when:** Adding new list pages, tables, or data panels.

---

## Deployment & Runtime Invariants

### INV-018 — Local-First Verification Before VPS
**Rule:** All fixes and features MUST be verified locally before touching the production VPS. Direct VPS editing as the first fix path is forbidden.
**Rationale:** Prevents unverified changes from breaking live clinics during work hours.
**Enforced by:** `AGENTS.md` §2 and `DEPLOYMENT.md`.
**Cite when:** Any deploy, hotfix, or infra change.

### INV-019 — Nginx Timeout Alignment for Exports
**Rule:** If the API supports Excel exports (>60s runtime), the production nginx `proxy_read_timeout`, `proxy_send_timeout`, and `send_timeout` MUST be ≥300s for the `/api` proxy block.
**Rationale:** Default 60s nginx timeouts kill large operational exports mid-stream.
**Enforced by:** `nginx.conf` and `nginx.docker.conf` directives.
**Cite when:** Adding new export types, changing nginx config, or modifying download routes.

### INV-020 — Version Bump for Runtime Changes
**Rule:** Any website or API runtime code change MUST bump `website/package.json` version (patch/minor/major). Docs-only governance changes do NOT require a version bump.
**Rationale:** Production release checks rely on version metadata for cache-busting and verification.
**Enforced by:** `AGENTS.md` §8 and `DECISIONS.md` DEC-20260502-05.
**Cite when:** Shipping frontend, API, or behavior changes.

### INV-022 — Deployment Candidate Contains Live Commit
**Rule:** Any NK, NK2, or NK3 deploy candidate must contain the target site's current `/version.json.gitCommit` and must list the full product-facing feature manifest before build.
**Rationale:** Deploying from a stale sibling worktree can erase features that were already live.
**Enforced by:** `scripts/deploy-build-args.sh` calling `scripts/deploy-preflight.js`; release planning may also run `scripts/deploy-worktree-audit.js`.
**Cite when:** Deploying, preparing a hotfix, or changing release scripts.

### INV-027 — Treatment Order Paid Amount Moves With Residual
**Rule:** Every write that adds or removes a `payment_allocations` row for a sale order MUST move `saleorders.totalpaid` by the same amount as `residual`, in the same statement, and copy the order's paid/owed onto the line of a single-line order. Never recompute `totalpaid` from allocations alone: legacy slips carry imported payments without allocations.
**Rationale:** Payment create/void/delete moved `residual` only, so `totalpaid` went stale on ~4,600 NK slips (customer profile, partner KPIs, services export and top spenders showed a wrong "paid").
**Enforced by:** `api/src/routes/payments.js` residual updates and `syncSingleLineOrderAmounts` in `api/src/routes/payments/helpers.js`; `api/src/routes/payments/__tests__/totalPaidSync.test.js`; repair `api/scripts/repair/2026-10-29-saleorder-totalpaid.sql`.
**Cite when:** Editing payment create/void/delete/allocation code or sale-order money fields.

### INV-028 — Treatment Payments Use the Deposit First
**Rule:** The payment form MUST fill the deposit source with `min(deposit balance, amount owed)`. A payment that leaves usable deposit MUST store `payments.deposit_skip_reason` (`other_service`, `customer_request`, `refund_pending`, `other` + note). `POST /api/Payments` MUST lock the customer row before it reads the balance, reject use above the balance, and store `not_given` when a client sends no reason. A failed balance load MUST block saving and MUST NOT show 0.
**Rationale:** Many payments were taken as cash/bank while a deposit was open, so deposits looked unused.
**Enforced by:** `api/src/routes/payments/depositRules.js`, `website/src/components/payment/PaymentForm.tsx`, `website/src/hooks/usePaymentDepositBalance.ts`; `api/tests/paymentDepositFirst.test.js`, `api/tests/paymentDepositConcurrency.integration.test.js`, `PaymentForm.submit.test.tsx`.
**Cite when:** Editing payment creation, the payment form, or the deposit balance formula.

---

## Incident-Derived Invariants

### INC-20260506-01 — Permission System Drift Lock
**Rule:** `partners.tier_id`, `employee_permissions.group_id`, and `permission_groups` MUST stay synchronized. A NULL `tier_id` on an active employee MUST NOT result in an empty effective permission set.
**Origin:** Permission system broke when tier_id was NULL for migrated employees; UI showed "No permissions" despite active status.
**Fix:** Ensure `resolveEffectivePermissions` handles NULL tier_id by falling back to employee-level overrides or a default group.
**Cite when:** Editing permission resolution, employee import, or tier assignment.

### INC-20260506-02 — Hosoonline Mixed Content Block
**Rule:** All Hosoonline image URLs returned to the frontend MUST use `https://` regardless of upstream scheme.
**Origin:** Live production blocked Hosoonline images due to mixed-content policy (HTTPS page loading HTTP image URLs).
**Fix:** Frontend HTTPS fallback in `AuthenticatedCheckupImage`; backend proxy normalizes URLs.
**Cite when:** Changing external checkup image URLs, proxy logic, or CDN config.

---

## Invariant Change Log

| Date | ID | Action | Commit / PR |
|---|---|---|---|
| 2026-05-13 | INV-001..INV-020 | Initial invariant set created | feat/complete-documentation-stack |
| 2026-05-13 | INC-20260506-01, INC-20260506-02 | Incident-derived invariants added | feat/complete-documentation-stack |
| 2026-07-04 | INV-021..INV-022 | Added investor same-portal customer scope and live-commit deploy continuity invariants | codex/nk2-investor-same-portal-ship |
| 2026-07-23 | INV-023 | Added historical customer-source attribution stability after the Q10 June report incident | codex/customer-source-incident-guard |
| 2026-07-23 | INV-024 | Added inactive-source selection and reference-retention safeguards | codex/customer-source-incident-guard |
| 2026-09-20 | INV-026 | Added 3-month lookback for calendar views and reports | feat/calendar-report-3mo-lookback |
| 2026-10-29 | INV-027 | Added treatment-order totalpaid moves with residual on every payment change | fix/saleorder-totalpaid-sync |
| 2026-12-23 | INV-028 | Added deposit-first treatment payments with a saved skip reason | feat/deposit-first-payment |
