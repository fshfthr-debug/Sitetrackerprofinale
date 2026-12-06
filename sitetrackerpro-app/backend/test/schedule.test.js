'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { parseProjectXml, MAX_TASKS } = require('../schedule');
const { buildPeachtreeJournal } = require('../tax-audit');

// A trimmed Microsoft Project XML export: the fields the importer reads, in the order Project
// writes them, plus the elements it must ignore (EarlyStart, Work, Priority).
const SAMPLE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Name>Nefas Silk G+6</Name>
  <Title>Programme</Title>
  <StartDate>2026-01-05T08:00:00</StartDate>
  <Tasks>
    <Task>
      <UID>1</UID>
      <ID>1</ID>
      <Name>Groundworks &amp; excavation</Name>
      <IsNull>0</IsNull>
      <WBS>1</WBS>
      <OutlineLevel>1</OutlineLevel>
      <Start>2026-01-05T08:00:00</Start>
      <Finish>2026-02-03T17:00:00</Finish>
      <Duration>PT240H0M0S</Duration>
      <PercentComplete>100</PercentComplete>
      <Milestone>0</Milestone>
      <Summary>1</Summary>
      <Critical>1</Critical>
      <ResourceNames>Excavation crew</ResourceNames>
    </Task>
    <Task>
      <UID>2</UID>
      <ID>2</ID>
      <Name>Bulk excavation</Name>
      <IsNull>0</IsNull>
      <OutlineNumber>1.1</OutlineNumber>
      <OutlineLevel>2</OutlineLevel>
      <Start>2026-01-05T08:00:00</Start>
      <Finish>2026-01-14T17:00:00</Finish>
      <Duration>PT64H0M0S</Duration>
      <PercentComplete>100</PercentComplete>
      <Milestone>0</Milestone>
      <Summary>0</Summary>
      <Critical>1</Critical>
    </Task>
    <Task>
      <UID>3</UID>
      <ID>3</ID>
      <Name>Blinding &amp; raft</Name>
      <IsNull>0</IsNull>
      <OutlineLevel>2</OutlineLevel>
      <Start>2026-01-15T08:00:00</Start>
      <Finish>2026-02-03T17:00:00</Finish>
      <Duration>PT120H0M0S</Duration>
      <PercentComplete>40</PercentComplete>
      <Milestone>0</Milestone>
      <Summary>0</Summary>
      <PredecessorLink>
        <PredecessorUID>2</PredecessorUID>
        <Type>1</Type>
        <LinkLag>4800</LinkLag>
        <LagFormat>7</LagFormat>
      </PredecessorLink>
    </Task>
    <Task>
      <UID>4</UID>
      <ID>4</ID>
      <Name>Site handover</Name>
      <IsNull>0</IsNull>
      <OutlineLevel>1</OutlineLevel>
      <Start>2026-07-01T08:00:00</Start>
      <Finish>2026-07-01T08:00:00</Finish>
      <Duration>PT0H0M0S</Duration>
      <PercentComplete>0</PercentComplete>
      <Milestone>1</Milestone>
      <Summary>0</Summary>
    </Task>
    <Task>
      <UID>5</UID>
      <IsNull>1</IsNull>
    </Task>
    <Task>
      <UID>6</UID>
      <ID>6</ID>
      <IsNull>0</IsNull>
      <OutlineLevel>1</OutlineLevel>
    </Task>
  </Tasks>
</Project>`;

test('reads tasks, dates, durations and the WBS from Project XML', () => {
  const { tasks, warnings, projectName } = parseProjectXml(SAMPLE);

  assert.strictEqual(projectName, 'Nefas Silk G+6');
  // The IsNull row and the unnamed row are not tasks.
  assert.strictEqual(tasks.length, 4);
  assert.strictEqual(warnings.length, 1, 'the unnamed task is reported, not silently dropped');

  const [summary, excavation, raft, handover] = tasks;

  assert.strictEqual(summary.name, 'Groundworks & excavation', 'entities are decoded');
  assert.strictEqual(summary.isSummary, true);
  assert.strictEqual(summary.durationDays, 30);

  assert.strictEqual(excavation.wbs, '1.1');
  assert.strictEqual(excavation.outlineLevel, 2);
  assert.strictEqual(excavation.startDate, '2026-01-05');
  assert.strictEqual(excavation.finishDate, '2026-01-14');
  assert.strictEqual(excavation.durationDays, 8, '64 hours at eight hours a day');

  // No WBS element: the code is derived from the outline level.
  assert.strictEqual(raft.wbs, '1.2');
  assert.strictEqual(raft.percentComplete, 40);
  // A one-day lag is 4,800 tenths of a minute; the predecessor is shown by its task number.
  assert.strictEqual(raft.predecessorText, '2 FS +1d');

  assert.strictEqual(handover.isMilestone, true);
  assert.strictEqual(handover.durationDays, 0);
});

test('refuses a file that is not Microsoft Project XML', () => {
  const { tasks, warnings } = parseProjectXml('<html><body>Not a plan</body></html>');
  assert.strictEqual(tasks.length, 0);
  assert.match(warnings[0].message, /Microsoft Project XML/);
});

test('refuses a Project file with no tasks', () => {
  const { tasks, warnings } = parseProjectXml('<Project><Name>Empty</Name><Tasks></Tasks></Project>');
  assert.strictEqual(tasks.length, 0);
  assert.match(warnings[0].message, /no <Task> entries/);
});

test('a plan longer than the import limit is truncated, not rejected', () => {
  const rows = Array.from({ length: MAX_TASKS + 5 }, (_, index) => `
    <Task>
      <UID>${index + 1}</UID>
      <ID>${index + 1}</ID>
      <Name>Activity ${index + 1}</Name>
      <OutlineLevel>1</OutlineLevel>
      <Start>2026-01-05T08:00:00</Start>
      <Finish>2026-01-06T17:00:00</Finish>
      <Duration>PT8H0M0S</Duration>
      <Summary>0</Summary>
    </Task>`).join('');

  const { tasks } = parseProjectXml(`<Project><Name>Big</Name><Tasks>${rows}</Tasks></Project>`);
  assert.strictEqual(tasks.length, MAX_TASKS);
});

// ==================== PEACHTREE JOURNAL ====================

const packWith = findings => ({ findings, project: { name: 'Nefas Silk' } });

const releasedFinding = {
  id: 1,
  reference: 'MOR-0001-01',
  checkedAt: '2026-03-02T09:00:00.000Z',
  supplier: 'Akaki OPC Supply',
  material: 'OPC cement',
  quantity: 600,
  unit: 'quintal',
  invoicedValue: 1056000,
  decision: 'RELEASED',
  hasInvoice: true
};

test('writes a balanced journal of four lines per released invoice', () => {
  const journal = buildPeachtreeJournal(packWith([releasedFinding]));

  assert.strictEqual(journal.invoices, 1);
  assert.strictEqual(journal.lines, 4);
  assert.strictEqual(journal.balanced, true);
  assert.strictEqual(journal.totalDebit, 1214400);
  assert.strictEqual(journal.totalCredit, 1214400);

  const rows = journal.csv.trim().split('\r\n');
  assert.strictEqual(rows[0], 'Date,Reference,Description,Account Code,Account Name,Debit,Credit');
  assert.strictEqual(rows.length, 5, 'a header and four posting lines');

  // 1,056,000 cost + 15% VAT debited; payable net of 2% withholding credited.
  assert.match(rows[1], /^2026-03-02,MOR-0001-01,.*,5100,.*,1056000\.00,0\.00$/);
  assert.match(rows[2], /^2026-03-02,MOR-0001-01,.*,1410,.*,158400\.00,0\.00$/);
  assert.match(rows[3], /,2100,.*,0\.00,1193280\.00$/);
  assert.match(rows[4], /,2200,.*,0\.00,21120\.00$/);
});

test('held invoices are kept out of the ledger', () => {
  const held = { ...releasedFinding, id: 2, reference: 'MOR-0002-02', decision: 'HELD' };
  const journal = buildPeachtreeJournal(packWith([releasedFinding, held]));

  assert.strictEqual(journal.invoices, 1);
  assert.strictEqual(journal.withheldInvoices, 1);
  assert.ok(!journal.csv.includes('MOR-0002-02'), 'a disputed invoice must not be posted');
});

test('an invoice without invoice detail produces no posting lines', () => {
  const noDetail = { ...releasedFinding, hasInvoice: false, invoicedValue: null };
  const journal = buildPeachtreeJournal(packWith([noDetail]));

  assert.strictEqual(journal.invoices, 0);
  assert.strictEqual(journal.lines, 0);
  assert.strictEqual(journal.csv.trim(), 'Date,Reference,Description,Account Code,Account Name,Debit,Credit');
});

test('a comma in a description is quoted, not split into a new column', () => {
  const journal = buildPeachtreeJournal(packWith([{ ...releasedFinding, supplier: 'Akaki, Addis' }]));
  const row = journal.csv.trim().split('\r\n')[1];
  assert.match(row, /"Invoice Akaki, Addis — OPC cement/);
});
