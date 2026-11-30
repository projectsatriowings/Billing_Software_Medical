# Test & Fix Report — 30 Nov 2026

## Summary

| | Start of day | After fixes |
|---|---|---|
| Automated tests run | 453 | 465 |
| Passed | 341 | 395 (85%) |
| Failed | 112 | 70 |

* Server and client type-check cleanly; client production build succeeds.
* No secrets from `.env` in the client bundle or the installers in `release/`.
* No SQL injection found in server routes.
* Browser smoke test (empty demo shop): Login, Dashboard, POS, Wholesale, Products, Categories,
  Inventory Hub, Stock Report, Sales Analysis, Customers, User Management load without errors.

## Bugs fixed today

### Security
1. **Hard-coded developer passcodes** (`dev@superadmin`, `dev@superadmin#2026`) unlocked Developer Mode
   even when `DEVELOPER_PASSCODE` was set. Removed; Developer Mode now needs the `.env` passcode only.
2. **Cashiers could open another branch's counter / shift.** A counter from another branch was accepted and
   the cashier was silently moved into that branch. Cashiers are now limited to their own branch.
3. **Invalid GSTINs accepted** when the PAN contained 1234 / 5678 / 9876 / 4321 / 7788. Only clear
   placeholders (`AAAAA0000A`, TEST, DEMO) still skip the checksum.

### Data correctness
4. **Bulk Import "Create New Product"** merged the row into the existing product and added its stock there.
   It now creates a separate product; **Restock** uses exactly the product the user picked.
5. **Bulk Import across branches** attached products to another branch's item with the same name.
   Matching is now per branch.
6. **Restock of a plain product** was reported as "created" and "Update prices" did not update it.
7. **Barcodes missing from the product list** for bulk-imported products; manufacturer barcodes shown as internal.
8. **Supplier invoice → Bulk Import (with HSN):** Stock column read as Purchase Date (stock 3 → 2001-02-28).
9. **Indian dates in Bulk Import** (28-11-2026, 05/11/2026) rejected or read month-first. Now day-first;
   Excel date cells exported unambiguously.
10. **Supplier invoice photos:** image clean-up before OCR never ran (library import bug) and dotted /
    coloured paper turned into speckle. OCR confidence on the sample bill went from 52% to 83%.
11. **Supplier invoice parsing:** rate taken as HSN, GST added to cost, Terms & Conditions read as a product.
    Rows are now read by QTY × RATE = AMOUNT; cost is the printed rate.

### Stability
12. **Fresh installs crashed** on damaged-stock entry, damaged returns, supplier returns and temporary sales:
    6 columns existed only in the live database (added by hand). Added as migration **v93**
    (`ADD COLUMN IF NOT EXISTS` — no-op on the live database).
13. **New shops had no branch** until the branches list was loaded, so adding products could fail.
    Registration now creates the shop's branch(es).
14. **Single-branch shops** can start a stock count from the "All branches" view.
15. **Server errors (500) on bad page numbers** in Expenses, Shifts, Invoices, Day Closing history, SMS log.
16. **Duplicate category names** (two "Shirts", "T-Shirts", …) shown twice in filters, causing React key errors.
17. **Auto category in Bulk Import:** Men's shirts picked the Boys' Wear category; duplicate category names
    caused no suggestion at all.

### Test suite
* `counter-reset-scenario.test.ts` writes to the **real Surya Cotton House shop** (creates/deletes
  invoices and counters, overwrites the main branch counter list). It was excluded from all runs.
  **Do not run `npm test` against the client's database until it uses its own test shop.**
* Fixed test runs hanging forever (database pools / server sockets never closed).
* 9 test files used a different DB driver than production; they now use the production `pg` driver
  against their own throw-away local database.
* Updated outdated tests (Excel 4-column format, optional supplier, variant barcodes).

## Remaining 70 failing tests (not fixed today)

Most check rules that have since changed. Each needs a decision before the test or code is changed:

| File | Failures | What it shows |
|---|---|---|
| masters | 23 | Expects a `counter` role that no longer exists (roles: owner, manager, cashier, accountant); later tests depend on it |
| shifts-db | 12 | Two cashiers on one counter — now blocked by the "counter in use" rule |
| wholesale-billing | 6 | Wholesale customer duplicate checks return 400 — needs review |
| stock-transfer (2 files) | 7 | Transfer create/accept returns 400 — needs review |
| promotions | 5 | Promotion set-up returns 400 — needs review |
| returns-exchange | 4 | Damaged-return / exchange amounts differ from test expectations (no crash any more) |
| role-dashboards / module-management | 6 | Expect old permission / developer-mode behaviour |
| others | 7 | Single checks (thermal receipt % column, SMS, SKU skip reason, counter report includes default COUNTER-1) |

The stock-transfer, wholesale and promotions groups were failing before today's changes and should be
checked by clicking through those screens before handover.

## Other findings

* **Dead code with known password:** `ensureDemoData()` in `server/src/routes/userManagement.ts` (never called)
  would create another shop's branches ("Shree Krishna–PORUR") and manager logins with password
  `Password123!`. Recommend deleting it.
* **Forgot password sends no email:** `.env` has no `MAIL_HOST`, `MAIL_USER`, `MAIL_PASS`, `APP_LOGIN_URL`.
* **Gemini bill reading:** API key is out of quota (429); bills currently use the local reader only.
* **`xlsx` library:** known high-severity issue with no npm fix; used only in the browser on user-chosen files.
* Demo shops Apollo Pharmacy, Anjappar, Vortex and Balaji have GSTINs with invalid check digits
  (only re-validated if changed). The client's shop GSTIN is valid.

## Before delivery

1. Restart the server (migration v93 applies automatically; it changes nothing on the live database).
2. Rebuild the installers in `release/` (current ones are from 28 Nov).
3. Add mail settings to `.env`; restore Gemini quota if bill reading by AI is wanted.
4. Click through Stock Transfer, Wholesale Billing, Promotions and Returns once in the app.
