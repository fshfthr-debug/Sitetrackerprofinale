-- ==================== FIXTURE: THE 504,680 CERTIFICATE ====================
-- The worked example from files/payment-certificates-design.md section 5.3, as data.
--
--   Contract sum 12,400,000   retention 5% capped at 620,000
--   advance 1,240,000 recovered at 20% of gross   VAT 15%   withholding 2%
--   Line 1.3: blockwork, 1,240 m2 at 1,850 ETB
--
--   Certificates 1-3 certified 620 m2  = 1,147,000.00
--   Certificate 4 measures  310 m2  =   573,500.00  (cumulative 930 m2, 75% of the line)
--     retention  5%    -28,675.00
--     advance   20%   -114,700.00
--     VAT       15%    +86,025.00
--     withhold   2%    -11,470.00
--     net payable      504,680.00
--
-- Run it inside a transaction you roll back. The ids are fixed (900001), so on a real database the
-- rollback is what keeps it harmless:
--
--   psql "$DATABASE_URL" -c "BEGIN" \
--     -f database/fixtures/payment-certificates-example.sql -c "ROLLBACK"
--
-- The test in backend/test/payment-certificates.test.js loads this same file (values are read from
-- the tables afterwards, so the assertion cannot drift from the fixture).

INSERT INTO users (id, email, password, full_name, role)
VALUES (900001, 'fixture-qs@example.test', 'not-a-real-password', 'Fixture QS', 'admin');

INSERT INTO projects (id, user_id, name, description)
VALUES (900001, 900001, 'Fixture: blockwork block', 'Payment certificate worked example');

INSERT INTO project_contract_terms
  (project_id, currency, contract_sum, retention_percent, retention_cap_amount,
   advance_amount, advance_recovery_percent, vat_percent, vat_on_gross, withholding_percent)
VALUES
  (900001, 'ETB', 12400000.00, 5.000, 620000.00, 1240000.00, 20.000, 15.000, TRUE, 2.000);

INSERT INTO boq_items
  (id, project_id, item_no, section, description, unit, contract_qty, rate)
VALUES
  (900001, 900001, '1.3', 'Blockwork',
   'Blockwork 200mm hollow blocks in cement mortar', 'm2', 1240.000, 1850.00);

-- Certificates 1-3, approved: 300 + 200 + 120 = 620 m2, 1,147,000.00.
INSERT INTO payment_certificates
  (id, project_id, certificate_no, kind, period_start, period_end, status,
   retention_percent, retention_cap_amount, advance_recovery_percent, vat_percent,
   withholding_percent, gross_amount, retention_amount, advance_recovered, vat_amount,
   withholding_amount, net_payable, cumulative_gross, created_by, approved_by, approved_at, paid_at)
VALUES
  (900001, 900001, 1, 'interim', '2026-08-01', '2026-08-31', 'paid',
   5.000, 620000.00, 20.000, 15.000, 2.000,
   555000.00, 27750.00, 111000.00, 83250.00, 11100.00, 488400.00, 555000.00,
   900001, 900001, '2026-09-05 09:00', '2026-09-20 09:00'),
  (900002, 900001, 2, 'interim', '2026-09-01', '2026-09-30', 'paid',
   5.000, 620000.00, 20.000, 15.000, 2.000,
   370000.00, 18500.00, 74000.00, 55500.00, 7400.00, 325600.00, 925000.00,
   900001, 900001, '2026-10-05 09:00', '2026-10-20 09:00'),
  (900003, 900001, 3, 'interim', '2026-10-01', '2026-10-31', 'approved',
   5.000, 620000.00, 20.000, 15.000, 2.000,
   222000.00, 11100.00, 44400.00, 33300.00, 4440.00, 195360.00, 1147000.00,
   900001, 900001, '2026-11-05 09:00', NULL);

INSERT INTO payment_certificate_lines
  (certificate_id, boq_item_id, item_no, description, unit, rate, contract_qty,
   previous_qty, period_qty, cumulative_qty, previous_amount, amount_this_period, cumulative_amount)
VALUES
  (900001, 900001, '1.3', 'Blockwork 200mm hollow blocks in cement mortar', 'm2', 1850.00, 1240.000,
   0.000, 300.000, 300.000, 0.00, 555000.00, 555000.00),
  (900002, 900001, '1.3', 'Blockwork 200mm hollow blocks in cement mortar', 'm2', 1850.00, 1240.000,
   300.000, 200.000, 500.000, 555000.00, 370000.00, 925000.00),
  (900003, 900001, '1.3', 'Blockwork 200mm hollow blocks in cement mortar', 'm2', 1850.00, 1240.000,
   500.000, 120.000, 620.000, 925000.00, 222000.00, 1147000.00);

-- Certificate 4's input: 310 m2 measured for November, not yet claimed.
INSERT INTO boq_measurements (id, boq_item_id, project_id, period_start, period_end, qty, note, source, measured_by)
VALUES (900001, 900001, 900001, '2026-11-01', '2026-11-30', 310.000,
        'Level 2 north wall, measured on site 30 Nov', 'manual', 900001);
