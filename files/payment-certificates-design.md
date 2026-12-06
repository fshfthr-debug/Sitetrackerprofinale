# Payment certificates: design note

Status: implemented. The tables in §2, the routes in §4 and the guards in §7 describe the shipped
code. Two migrations followed the first one: `2026-12-05-certificate-rejected-reason.sql` and
`2026-12-05-measurement-claim-index.sql`. Where this note and the code disagree, the code wins and
this note is out of date.

The feature turns measured work into a signed, payable amount: a BOQ line is measured for a
period, valued at its contract rate, and rolled into an interim payment certificate that deducts
retention, advance recovery and the value already certified.

---

## 1. What exists today, and the gap

| Today | Where | Why it cannot certify |
| --- | --- | --- |
| `project_progress.progress_percent` | one number per project, one row per update | A project percentage cannot be valued; there is no line, unit or rate behind it |
| `bom` (`components` TEXT, `total_cost`) | generated from BIM/BOQ takeoff, latest row wins | It is a cost estimate, not a contract BOQ: no item numbers, no contract quantities, no rates, no revisions |
| `project_material_rates` | material + unit + rate | Material rates only; no labour, plant or measured quantity |
| `budget_forecast` | materials/labour/equipment/contingency | Planning figures, not measured work |

So the missing layer is **a rated contract BOQ plus per-period measurement of it**. Everything
else in this design is arithmetic on top of those two tables.

Design consequence, still true now that the feature is built: `project_progress.progress_percent`
was left alone (manual, used by the dashboard and `tax-audit.js`) and line-level quantity was not
retrofitted into the existing progress rows. The *financial* progress figure certification makes
possible is still a follow-up — see §9.

---

## 2. Data model

Money is `DECIMAL(18,2)`, quantities `DECIMAL(14,3)`, percentages `DECIMAL(6,3)`. Integer ids,
matching the rest of the schema. All new tables cascade from `projects`.

**Creation order** (the sections below follow the workflow, not the DDL order, so `boq_variations`
and `payment_certificates` come before the tables that reference them):

```
project_contract_terms -> boq_variations -> boq_items -> payment_certificates
  -> payment_certificate_lines -> boq_measurements -> certificate_payments
```

### 2.1 Contract terms

```sql
CREATE TABLE IF NOT EXISTS project_contract_terms (
  id                        SERIAL PRIMARY KEY,
  project_id                INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  currency                  VARCHAR(8)   NOT NULL DEFAULT 'ETB',
  contract_sum              DECIMAL(18,2) NOT NULL DEFAULT 0,  -- cached from BOQ lines
  retention_percent         DECIMAL(6,3) NOT NULL DEFAULT 5,
  retention_cap_amount      DECIMAL(18,2),                     -- NULL = no cap
  advance_amount            DECIMAL(18,2) NOT NULL DEFAULT 0,
  advance_recovery_percent  DECIMAL(6,3) NOT NULL DEFAULT 0,   -- % of each certificate's gross
  vat_percent               DECIMAL(6,3) NOT NULL DEFAULT 15,
  vat_on_gross              BOOLEAN      NOT NULL DEFAULT TRUE, -- see §5.2
  withholding_percent       DECIMAL(6,3) NOT NULL DEFAULT 2,
  updated_at                TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by                INTEGER REFERENCES users(id) ON DELETE SET NULL
);
```

`contract_sum` is re-derived from the BOQ lines on every change; it is never typed in independently.
One row per project, created on first use.

### 2.2 Variations

```sql
CREATE TABLE IF NOT EXISTS boq_variations (
  id              SERIAL PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ref             VARCHAR(40)  NOT NULL,           -- 'VO-003'
  title           VARCHAR(200) NOT NULL,
  description     TEXT,
  status          VARCHAR(16)  NOT NULL DEFAULT 'draft',  -- draft|submitted|approved|rejected
  amount_etb      DECIMAL(18,2),                          -- quoted value, for the variation register
  approved_at     TIMESTAMP,
  approved_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rejected_reason TEXT,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, ref)
);
```

Variation lines live in `boq_items` with `variation_id` set. Lines of a `draft` or `submitted`
variation are visible on the certificate draft but **not certifiable**: the valuation query filters
`variation_id IS NULL OR variation.status = 'approved'`. Approval is a status change, not a copy,
so a line never exists twice.

Status today: the table ships and the valuation and measurement queries already filter on it, but
no route creates a variation or changes its status (§4). A BOQ line can still be given a
`variationId` when it is created or imported — and because nothing in the app can set a variation
to `approved`, that line can never be measured or certified yet. The columns are shipped; the
workflow is not.

### 2.3 BOQ lines

```sql
CREATE TABLE IF NOT EXISTS boq_items (
  id              SERIAL PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  variation_id    INTEGER REFERENCES boq_variations(id) ON DELETE RESTRICT,  -- NULL = contract line
  item_no         VARCHAR(40)  NOT NULL,          -- '1.3', 'A.2.1'
  section         VARCHAR(120),                   -- 'Substructure', 'Blockwork'
  description     TEXT         NOT NULL,
  unit            VARCHAR(24)  NOT NULL,          -- m3, m2, m, no, kg, ls
  contract_qty    DECIMAL(14,3) NOT NULL,
  rate            DECIMAL(18,2) NOT NULL,
  contract_amount DECIMAL(18,2) GENERATED ALWAYS AS (ROUND(contract_qty * rate, 2)) STORED,
  status          VARCHAR(16)  NOT NULL DEFAULT 'active',  -- active|suspended|cancelled
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, item_no)
);
```

* `item_no` is unique per project so a printed certificate matches the contract page by page.
* A `cancelled` line stays for history but cannot be measured; its certified value is not reversed
  silently — a negative measurement is used instead, so the trail shows why.
* Rate is on the line. If the contract re-prices, a new line (or an approved variation line) is
  used; existing certificates keep their snapshots (§2.5) and are never recalculated.

### 2.4 Certificates (header)

```sql
CREATE TABLE IF NOT EXISTS payment_certificates (
  id                       SERIAL PRIMARY KEY,
  project_id               INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  certificate_no           INTEGER NOT NULL,            -- 1, 2, 3 ... per project
  kind                     VARCHAR(24) NOT NULL DEFAULT 'interim', -- interim|retention_release|final
  period_start             DATE NOT NULL,
  period_end               DATE NOT NULL,
  status                   VARCHAR(16) NOT NULL DEFAULT 'draft', -- draft|submitted|approved|rejected|paid
  -- frozen copies of the terms used, so a later terms change cannot rewrite history
  retention_percent        DECIMAL(6,3) NOT NULL,
  retention_cap_amount     DECIMAL(18,2),
  advance_recovery_percent DECIMAL(6,3) NOT NULL,
  vat_percent              DECIMAL(6,3) NOT NULL,
  withholding_percent      DECIMAL(6,3) NOT NULL,
  -- totals, computed by §5 and stored
  gross_amount             DECIMAL(18,2) NOT NULL DEFAULT 0,
  retention_amount         DECIMAL(18,2) NOT NULL DEFAULT 0,
  advance_recovered        DECIMAL(18,2) NOT NULL DEFAULT 0,
  vat_amount               DECIMAL(18,2) NOT NULL DEFAULT 0,
  withholding_amount       DECIMAL(18,2) NOT NULL DEFAULT 0,
  other_deductions         DECIMAL(18,2) NOT NULL DEFAULT 0,
  net_payable              DECIMAL(18,2) NOT NULL DEFAULT 0,
  cumulative_gross         DECIMAL(18,2) NOT NULL DEFAULT 0,  -- including this certificate
  notes                    TEXT,
  rejected_reason          TEXT,                         -- added by 2026-12-05-certificate-rejected-reason.sql
  created_by               INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at               TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  submitted_at             TIMESTAMP,
  approved_by              INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at              TIMESTAMP,
  paid_at                  TIMESTAMP,
  locked_at                TIMESTAMP,                    -- set on submit; nothing recomputes after it
  UNIQUE (project_id, certificate_no),
  CHECK (period_end >= period_start),
  CHECK (status <> 'approved' OR approved_at IS NOT NULL),
  CHECK (status <> 'paid' OR paid_at IS NOT NULL)
);
```

### 2.5 Certificate lines (the immutable snapshot)

```sql
CREATE TABLE IF NOT EXISTS payment_certificate_lines (
  id                 SERIAL PRIMARY KEY,
  certificate_id     INTEGER NOT NULL REFERENCES payment_certificates(id) ON DELETE CASCADE,
  boq_item_id        INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE RESTRICT,
  item_no            VARCHAR(40) NOT NULL,     -- snapshot
  description        TEXT NOT NULL,            -- snapshot
  unit               VARCHAR(24) NOT NULL,     -- snapshot
  rate               DECIMAL(18,2) NOT NULL,   -- snapshot
  contract_qty       DECIMAL(14,3) NOT NULL,   -- snapshot
  previous_qty       DECIMAL(14,3) NOT NULL,   -- cumulative certified before this certificate
  period_qty         DECIMAL(14,3) NOT NULL,   -- measured this period
  cumulative_qty     DECIMAL(14,3) NOT NULL,   -- previous + period
  previous_amount    DECIMAL(18,2) NOT NULL,   -- value certified before, at the rates that applied
  amount_this_period DECIMAL(18,2) NOT NULL,   -- §5.1
  cumulative_amount  DECIMAL(18,2) NOT NULL,
  UNIQUE (certificate_id, boq_item_id)
);
```

Why the snapshot duplicates the BOQ: a certificate is a document a consultant signs and an auditor
reads years later. If item 1.3 is re-priced or its description corrected next month, certificate 4
must still print what was signed. Storing `previous_amount` also solves the re-pricing case in
§5.1 — the line's this-period value is the difference of two stored amounts, not of a cumulative
quantity times today's rate.

### 2.6 Measurements

```sql
CREATE TABLE IF NOT EXISTS boq_measurements (
  id             SERIAL PRIMARY KEY,
  boq_item_id    INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE CASCADE,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  period_start   DATE NOT NULL,
  period_end     DATE NOT NULL,
  qty            DECIMAL(14,3) NOT NULL,          -- measured THIS period, may be negative
  note           TEXT,
  evidence_url   TEXT,                            -- photo / survey sheet in the existing bucket
  source         VARCHAR(24) NOT NULL DEFAULT 'manual',  -- manual|bim|cut_fill|import
  measured_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  measured_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  certificate_id INTEGER REFERENCES payment_certificates(id) ON DELETE SET NULL,
  CHECK (period_end >= period_start)
);
CREATE INDEX IF NOT EXISTS boq_measurements_item_idx ON boq_measurements (boq_item_id, period_end);
-- Deliberately no unique index on (boq_item_id, period_end): two measurements of the same line in
-- the same period are normal, and a draft claims every unclaimed measurement in its period, so
-- such an index makes recalculation fail. A row has one certificate_id and certificates may not
-- overlap periods, which is what actually prevents certifying a quantity twice.
-- (Dropped for databases that already had it by 2026-12-05-measurement-claim-index.sql.)
```

Measurements are *period* quantities, not cumulative. Cumulative is always `SUM(qty)`, which makes
a correction a new negative row rather than an edit — the audit trail stays intact and no
certificate needs rewriting to fix a typo.

`certificate_id` links a measurement to the certificate that consumed it. Once a certificate leaves
`draft`, its measurements are frozen (guard in §7.3): the same quantity cannot be certified twice,
which is the single most expensive bug this feature could have.

### 2.7 Payments received

```sql
CREATE TABLE IF NOT EXISTS certificate_payments (
  id             SERIAL PRIMARY KEY,
  certificate_id INTEGER NOT NULL REFERENCES payment_certificates(id) ON DELETE CASCADE,
  amount         DECIMAL(18,2) NOT NULL CHECK (amount > 0),
  paid_on        DATE NOT NULL,
  reference      VARCHAR(120),
  recorded_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

The shipped `pay` step writes one receipt for the full `net_payable`, dated today, and stamps
`paid_at`. There is no receipt endpoint (§4), so a partial payment cannot be recorded in the app even
though the table can hold one; an instalment means inserting the row directly for now.

---

## 3. Status machine

```
draft ──submit──> submitted ──approve──> approved ──pay──> paid
                     │
                     └──reject──> rejected        (terminal: its work returns to the register)

rejected / submitted / approved / paid ──> immutable
```

* `draft` is the only mutable state. `recalculate` is refused elsewhere with `certificate_locked`.
* `submit` sets `submitted_at` and `locked_at`. Approval does **not** require a different user from
  `created_by` — see §7.4.
* `reject` moves `submitted` to `rejected`; it does not return the certificate to `draft`. It
  releases the measurements it claimed (`certificate_id = NULL`), stores the reason on
  `rejected_reason` and writes an audit entry. Nothing is deleted. A corrected certificate is
  drafted fresh for the period.
* `pay` moves `approved` to `paid`, stamps `paid_at` and inserts one `certificate_payments` row for
  `net_payable`. Any other starting state is refused with `invalid_transition`.

---

## 4. Endpoints

All under `verifyToken` + `requireProjectAccess`, following the existing route style. Every
money-changing call is admin-only (`guardAdmin`), approval included. The approve route does **not**
refuse self-approval — see §7.4.

Shipped routes (paths use `:projectId` and `:certificateId` in the code):

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/projects/:id/contract-terms` | Read the terms; defaults are created on first use |
| PUT | `/api/projects/:id/contract-terms` | Set retention, cap, advance, recovery, VAT, withholding |
| GET | `/api/projects/:id/boq` | Lines + contract sum + certified-to-date per line |
| POST | `/api/projects/:id/boq/items` | Add a contract line |
| PATCH | `/api/projects/:id/boq/items/:itemId` | Edit while uncertified (rate/qty/description) |
| DELETE | `/api/projects/:id/boq/items/:itemId` | Refused once the line appears on a certificate |
| POST | `/api/projects/:id/boq/import` | Import a priced bill as `{ items }` (the screen parses the CSV), all-or-nothing |
| GET | `/api/projects/:id/measurements?boqItemId&from&to&unclaimed` | Measurement register, with the unclaimed quantity per line |
| POST | `/api/projects/:id/measurements` | Record one period quantity (`boqItemId`, `periodStart`, `periodEnd`, `qty`, `note`) |
| GET | `/api/projects/:id/certificates` | List: no, period, status, gross, net, cumulative |
| POST | `/api/projects/:id/certificates` | Create a draft for a period and value it immediately |
| GET | `/api/projects/:id/certificates/:cid` | Header + lines + totals + reconciliation |
| POST | `/api/projects/:id/certificates/:cid/recalculate` | Rebuild lines from unclaimed measurements |
| POST | `/api/projects/:id/certificates/:cid/submit` | Lock and hand over |
| POST | `/api/projects/:id/certificates/:cid/approve` | Admin, reconciliation must pass, self-approval allowed |
| POST | `/api/projects/:id/certificates/:cid/reject` | Reason required; releases the measurements |
| POST | `/api/projects/:id/certificates/:cid/pay` | Record the net payable as received today |

Designed but **not built**, so no client should call them: `GET`/`POST /variations` and variation
approve/reject, `PATCH /certificates/:cid` (notes, `other_deductions`, period), `DELETE
/measurements/:mid`, `POST /certificates/:cid/payments`, `GET /certificates/:cid/print` and `GET
/financials`. The `boq_variations` and `certificate_payments` tables exist and are read, but only
`pay` writes a payment row; `other_deductions` can only be set by SQL today.

`POST /certificates` creates the draft and immediately runs the same code as `recalculate`, so the
response already contains the lines. Both return the same body (abridged; camelCase, as the API
returns it):

```json
{
  "certificate": { "id": 12, "certificateNo": 4, "status": "draft",
                   "periodStart": "2026-11-01", "periodEnd": "2026-11-30",
                   "grossAmount": 573500.00, "retentionAmount": 28675.00,
                   "advanceRecovered": 114700.00, "vatAmount": 86025.00,
                   "withholdingAmount": 11470.00, "netPayable": 504680.00,
                   "cumulativeGross": 1720500.00, "rejectedReason": null },
  "lines": [ { "itemNo": "1.3", "unit": "m2", "rate": 1850.00,
               "previousQty": 620.000, "periodQty": 310.000, "cumulativeQty": 930.000,
               "previousAmount": 1147000.00, "amountThisPeriod": 573500.00 } ],
  "reconciliation": { "linesSum": 573500.00, "cumulativeSum": 573500.00, "ok": true },
  "warnings": []
}
```

`warnings` carries three codes on a draft: `over_contract_qty` ("line 1.4 is measured at 108% of its
contract quantity"), `retention_cap` and `advance_repaid`. An overlapping period is not a warning:
creating a certificate whose period overlaps another is refused outright with `period_overlap`
(§7.9). A draft with warnings can still be submitted, and nothing about warnings gates approval.

---

## 5. The arithmetic, line by line

### 5.1 One line, this period

```
period_qty         M  = SUM(boq_measurements.qty) for this item, this period, unclaimed
previous_qty       P  = SUM(period_qty) of this item's lines on approved/paid certificates
cumulative_qty     C  = P + M
previous_amount    PA = SUM(amount_this_period) of this item's lines on approved/paid certificates
amount_this_period A  = ROUND(C * rate, 2) - PA
cumulative_amount     = ROUND(C * rate, 2)
```

When the rate has never changed, `A == M * rate`. When it has, `A` is still correct because `PA`
was stored at the rates that applied then — which is exactly why §2.5 stores amounts instead of
recomputing them from `cumulative_qty`.

Guard: `C > contract_qty` does not block (over-measurement happens) and nothing is asked of the
approver: the draft carries an `over_contract_qty` warning and approval is gated only by §6. There
is no `accept_overrun` flag in the shipped code.

### 5.2 Certificate totals, in this order

```
gross    G  = SUM(A) over all certifiable lines (contract + approved variations)
retention   = MIN(retention_percent/100 * G, remaining_cap)
              remaining_cap = retention_cap_amount - retention_held_to_date
advance     = MIN(advance_recovery_percent/100 * G, advance_outstanding)
vat         = vat_percent/100 * (vat_on_gross ? G : G - retention)
withholding = withholding_percent/100 * G              (on the ex-VAT value)
net         = G + vat - retention - advance - withholding - other_deductions
```

Order matters and is why it is written out:

* **Retention against the cap** — the cap is a money ceiling on total retention held across the
  whole project, not a percentage of this certificate, so it must be applied to the accumulated
  figure, and this certificate's retention is the smaller of the two.
* **Advance recovery on gross, before retention** — the advance was paid against the contract
  value, so recovering a percentage of the *gross* value is the standard pro-rata method. A fixed
  instalment cannot be represented yet: there is no route that sets `other_deductions` (§4), so a
  contract that recovers a fixed monthly amount needs SQL.
* **VAT on gross, not on the net payable** — VAT is charged on the value of the supply. Retention
  and advance recovery change when money moves, not the price, so they do not shrink the VAT base.
  `vat_on_gross = FALSE` exists for the (unusual) case a consultant insists otherwise; it is a
  config flag rather than a code branch so the difference is visible per project.
* **Withholding on gross** for the same reason: it is a tax on the supply value.

`cumulative_gross = SUM(gross_amount)` of approved/paid certificates including this one.

### 5.3 Worked example

Contract terms: contract sum 12,400,000; retention 5% capped at 5% of the contract sum (620,000);
advance 1,240,000 recovered at 20% of gross; VAT 15%; withholding 2%.

Line 1.3, "Blockwork 200mm hollow blocks in cement mortar", unit m², contract qty 1,240, rate 1,850.

| | Quantity | Value |
| --- | --- | --- |
| Certified on certificates 1–3 | 620.000 m² | 1,147,000.00 |
| Measured this period | 310.000 m² | |
| Cumulative | 930.000 m² (75% of contract qty) | 1,720,500.00 |
| **This period** | **310.000 m²** | **573,500.00** |

Certificate 4, with this as the only line measured in the period (real certificates have many; the
formula is linear, so one line keeps the example readable):

| Step | Calculation | Amount |
| --- | --- | --- |
| Gross work done | 930 × 1,850 − 1,147,000 | 573,500.00 |
| Retention 5% (cap not reached: 28,675 of the 620,000 ceiling; 57,350 already held) | 0.05 × 573,500 | −28,675.00 |
| Advance recovery 20% (outstanding 1,010,600 after 229,400 recovered) | 0.20 × 573,500 | −114,700.00 |
| VAT 15% on gross | 0.15 × 573,500 | +86,025.00 |
| Withholding 2% on gross | 0.02 × 573,500 | −11,470.00 |
| **Net payable** | 573,500 + 86,025 − 28,675 − 114,700 − 11,470 | **504,680.00** |

Cumulative gross after certificate 4 is 1,720,500 (1,147,000 already certified plus 573,500). In
this example no other line has been certified yet, so that is 13.9% of the 12,400,000 contract sum
— against 75% physical progress on line 1.3.
Real projects diverge for their own reasons (front-loaded preliminaries, unmeasured work, slow
variation approval), and showing both figures side by side is the point.

### 5.4 Re-measurement and corrections

A wrong measurement is fixed with a negative row: `qty = -12.000` with a note. That flows through
the same formula, producing a negative `amount_this_period` on the next certificate, which reduces
`net_payable`. It can go below zero on a small certificate: the arithmetic has no floor and raises
no warning for it, so a negative net payable reaches the screen as a negative number. Nothing is
edited after approval.

### 5.5 Rounding

Round at line level to 2 decimals, then sum. Never compute the total from unrounded lines: two
orders of operation give two different totals, and an auditor will find the cent.

---

## 6. Reconciliation invariant

Run on `approve`, and returned with every certificate read so the screen can show it on a draft —
submission is not gated on it. Per BOQ line:

```
SUM(amount_this_period) over approved/paid certificates + this one
  ==  cumulative_amount on that line's most recent certificate
```

Only the latest line per item is used for the right-hand side. Summing cumulative amounts across
certificates would count earlier work once per certificate — 2.6 million against 1.7 million in
the worked example — which is why the check is per line, not a single grand total.

This catches the class of bug where a line is re-priced mid-contract, a variation line moves, or a
certificate is rejected after approval. A mismatch blocks approval with both totals in the message
("its lines add up to X against Y certified so far"); it does not name the offending items, because
the check compares two sums and keeps only the totals. It is one SQL statement and the cheapest
insurance in the design.

---

## 7. Guards and invariants

What the shipped code enforces, in the order a certificate meets it. The error code each guard
returns is named so the screen text and the guard can be traced to each other.

1. **Terms before lines** — every BOQ write calls `ensureTerms`, so `project_contract_terms` is
   created with defaults on first use rather than requiring a setup step.
2. **Rate is validated, zero is allowed** — a negative rate is refused (`invalid_boq_item`); a
   zero-rate line is accepted and certifies at 0, as an "included" BOQ line should.
3. **No double certification** — `recalculate` values only measurements that are unclaimed
   (`certificate_id IS NULL`) or already claimed by this same draft, then claims them. There is
   deliberately no unique index on `(boq_item_id, period_end)` (§2.6): two measurements of one line
   in one period are normal. What actually prevents certifying a quantity twice is that a row has a
   single `certificate_id` and certificates may not overlap periods.
4. **No self-approval check — removed.** `approved_by` is recorded, but approval succeeds when the
   approver is the certificate's own creator. The rule was written and then taken out: a project is
   reachable only by its owner today (owner-only via `userOwnsProject`), so refusing self-approval
   would make approval impossible for every project. When projects can be shared, the check belongs
   next to the ownership test. Until then separation of duties is a procedure, not a guard.
5. **Draft-only mutation** — `recalculate` re-reads the certificate `FOR UPDATE` and refuses any
   status but `draft` (`certificate_locked`); `submit` sets `submitted_at` and `locked_at`.
6. **Certified lines are history** — a BOQ line on any certificate cannot be edited
   (`item_certified`) or deleted; the correction routes are a negative measurement,
   or a variation line once variations can be created and approved (§2.2).
7. **Measurable lines only** — a cancelled line (`item_cancelled`) or a line on a variation that is
   not approved (`variation_not_approved`) cannot be measured, so no row can sit unclaimed forever.
8. **Measurement sanity** — the quantity must be a finite, non-zero number; a negative quantity (a
   correction) must carry a note (`invalid_measurement`).
9. **Period overlap** — creating a certificate refuses a period that overlaps a certificate that is
   not `rejected` (`period_overlap`).
10. **A draft must value something** — `submit` refuses a certificate with no lines
    (`empty_certificate`).
11. **Approval must reconcile** — `approve` runs the §6 check and refuses a mismatch with
    `reconcile_failed`, naming both totals.
12. **Reject must say why** — a blank reason is refused (`reason_required`); a successful reject
    releases the certificate's measurements (`certificate_id = NULL`) so the work can be certified
    again.
13. **Only the listed transitions** — `CERTIFICATE_STEPS` allows draft→submitted,
    submitted→approved, submitted→rejected and approved→paid; anything else is `invalid_transition`,
    with the current status in the message.
14. **Project scope** — every query carries `project_id`, as `market-prices.js` and `gis.js` already
    do. All mutating routes also sit behind `guardAdmin` (`insufficient_role`).

---

## 8. RBAC and audit

* Read: any role with project access (`viewer`, `admin`) — a certificate is the kind of document a
  viewer must be able to open.
* Draft/prepare: `admin` today. If a `qs` (quantity surveyor) role is added later it gets draft
  rights; the approver stays `admin`.
* Approve: `admin`, with no separation-of-duties check yet (§7.4) — the creator may approve. A
  consultant-approver role and a "not the creator" rule are the natural follow-up once a project can
  be shared.
* Every transition writes an `activity_logs` entry through the existing `audit.record()` helper:
  `certificate.created`, `.recalculated`, `.submitted`, `.approved`, `.rejected`, `.paid`, with the
  status, the net and (on a reject) the reason in the payload — a certificate dispute is settled by
  that trail, not by table state. `variation.approved` is in the design but cannot fire until
  variations have routes (§2.2). A failed audit write is logged and does not fail the transition.
  Nothing reads back the `approved_by` column yet, which is the other reason §7.4 is unenforced.

---

## 9. Derived progress — not built

Planned for the project dashboard, without touching `project_progress`. Nothing in the app computes
or displays this today:

```
financial_progress_percent = cumulative_gross / contract_sum * 100
```

and per line `cumulative_qty / contract_qty`. Where the manual `progress_percent` and the financial
figure diverge by more than a configurable threshold, the dashboard shows both rather than silently
trusting either — the divergence is usually front-loaded value or unmeasured work, and it is
information, not an error.

Optional later: a `bim_components.boq_item_id` column so a BIM element count can propose a
measurement (`source = 'bim'`), with the QS confirming. Not part of this build.

---

## 10. Assumptions the code ships with, still to confirm

These were open questions when the feature was designed. The code picked an answer for each; the
answer is listed, so what remains is confirming it against a real contract rather than deciding it
before writing code.

1. **Withholding tax** — 2% of gross is applied, as the `project_contract_terms` default. Confirm it
   matches the contract and whether the employer withholds it instead.
2. **Retention cap** — 5% of contract sum is only the default; the cap is whatever the project sets.
   Release has no rule: `kind = 'retention_release'` exists, but nothing triggers it or computes a
   release amount.
3. **Advance** — percentage pro-rata is what the arithmetic does. Fixed instalments are not
   representable (§5.2).
4. **Variations** — only approved variation lines are certified, and nothing can approve a variation
   yet (§2.2), so this one is still genuinely open.
5. **Who signs** — one approver, and it may be the certificate's own creator (§7.4). Two signatures
   would need a `certificate_approvals` table instead of the two columns.
6. **Currency** — one currency per project: `currency` defaults to ETB and nothing converts, so a
   multi-currency contract would need a rate table.

---

## 11. Build order: what shipped, in the order it was built

1. **Shipped** — `project_contract_terms` + `boq_items` + CSV import, the BOQ screen with
   certified-to-date, and the contract-terms screen.
2. **Shipped** — measurements and the measurement register.
3. **Shipped** — create draft → recalculate → the arithmetic in §5, with §5.3's numbers as the test
   fixture (504,680.00 comes out of it).
4. **Shipped** — submit/approve/reject/pay with audit entries, including the `rejected_reason`
   column and the removal of the faulty measurement-claim index.
5. **Not built** — the print view. `pay` writes a receipt row, but there is no receipt screen or
   endpoint (§4).
6. **Half** — the reconciliation invariant gates approval (shipped); variations are tables only.
7. **Not built** — the retention release certificate and the financial dashboard.

What is live is items 1–4. The rest is still design, and §4's "designed but not built" list is the
short version.
