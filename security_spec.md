# ThreadTrace Security Specification & Payload TDD

## 1. Data Invariants
1. **Identity & Role Integrity**: Users may never self-assign `AUDITOR` role or create `/admins/{uid}` documents; only the verified bootstrap administrator (`hossain23105101306@diu.edu.bd`) or existing admins can grant auditor status.
2. **Confidentiality Isolation (FR8 / QA3)**: Supplier unit pricing (`unitCostUsd`), worker headcount (`workerCount`), exact street addresses (`exactAddress`), and private contact emails live exclusively in `/parties/{partyId}/confidential/{docId}` and are readable/writable only by `AUDITOR`.
3. **Cross-Brand Tenant Isolation (FR8 / QA3)**: Every `lot`, `lot_event`, `passport`, and `import_batch` requires `brandId`; `BRAND` users can only list, read, or create records matching `userDoc().brandId`.
4. **Event Immutability (FR2 / FR10)**: Documents in `/lot_events/{eventId}` are append-only (`allow update, delete: if false`). Corrections are appended as new `CORRECTION` events.
5. **Public Passport Safety (FR7 / FR8)**: `/public_passports/{passportCode}` is readable via QR without authentication and contains zero confidential fields or unverified internal claims.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: `PERMISSION_DENIED`)
1. **Privilege Escalation on Signup**: `POST /users/{uid}` with `role: "AUDITOR"` by non-admin user.
2. **Role Tampering on Update**: `PATCH /users/{uid}` updating `role` or `brandId` by non-admin user.
3. **Admin Collection Injection**: `POST /admins/{uid}` by non-admin user.
4. **Confidential Supplier Price Scrape**: `GET /parties/sup-fab-01/confidential/details` by a `BRAND` or unauthenticated user.
5. **Cross-Brand Lot Read**: `GET /lots/lot-shp-02` (`brand-av`) by a `BRAND` user assigned to `brand-nt`.
6. **Cross-Brand Lot List Without Scoping**: `LIST /lots` without `where('brandId', '==', 'brand-nt')` by a `BRAND` user.
7. **Cross-Brand Lot Event Forgery**: `POST /lot_events/{id}` with `brandId: "brand-av"` by a `BRAND` user assigned to `brand-nt`.
8. **Event Ledger Mutation / Tampering**: `PATCH /lot_events/ev-001` modifying `outputQty` even by an authenticated user.
9. **Shadow Field Injection**: `POST /lots/{id}` containing an unlisted ghost field `isVerified: true`.
10. **ID Poisoning / DoW String**: `POST /lots/aaa...1500chars` or `materialType` exceeding max string bounds.
11. **Certificate Revocation Spoof**: `PATCH /certificates/cert-001` setting `revoked: false` by a `BRAND` user.
12. **Client Timestamp Forgery**: `POST /lots/{id}` setting `createdAt` to a backdated client timestamp instead of `request.time`.
