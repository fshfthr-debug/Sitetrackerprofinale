import { describe, it, expect } from 'vitest';
import { parseMsProjectXml, parsePrimaveraXer } from '../src/engine/core/scheduleImport';

describe('schedule import', () => {
  it('parses MS Project XML tasks and dependencies', () => {
    const xml = `<?xml version="1.0"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Tasks>
    <Task>
      <UID>1</UID>
      <ID>1</ID>
      <Name>Excavation</Name>
      <WBS>1</WBS>
      <OutlineLevel>1</OutlineLevel>
      <PercentComplete>25</PercentComplete>
      <Notes>Dig</Notes>
    </Task>
    <Task>
      <UID>2</UID>
      <ID>2</ID>
      <Name>Foundation</Name>
      <WBS>2</WBS>
      <OutlineLevel>1</OutlineLevel>
      <PercentComplete>0</PercentComplete>
      <PredecessorLink>
        <PredecessorUID>1</PredecessorUID>
      </PredecessorLink>
    </Task>
  </Tasks>
</Project>`;
    const res = parseMsProjectXml(xml);
    expect(res.activities.length).toBe(2);
    expect(res.activities[0].code).toBe('1');
    expect(res.activities[0].name).toBe('Excavation');
    expect(res.activities[0].progressPct).toBe(25);
    expect(res.activities[0].notes).toBe('Dig');
    expect(res.dependencies.length).toBe(1);
  });

  it('parses Primavera XER tasks and dependencies', () => {
    const xer = [
      'ERMHDR',
      '%T\tPROJWBS',
      '%F\twbs_id\twbs_name',
      '%R\t1\tGeneral',
      '%T\tTASK',
      '%F\ttask_id\ttask_code\ttask_name\twbs_id\tpercent_complete',
      '%R\t1\tA1\tExcavation\t1\t25',
      '%R\t2\tA2\tFoundation\t1\t0',
      '%T\tTASKPRED',
      '%F\ttask_id\tpred_task_id\tpred_type',
      '%R\t2\t1\tFS',
      '%E',
    ].join('\n');
    const res = parsePrimaveraXer(xer);
    expect(res.activities.length).toBe(2);
    expect(res.activities[0].code).toBe('A1');
    expect(res.activities[0].name).toBe('Excavation');
    expect(res.activities[0].progressPct).toBe(25);
    expect(res.activities[0].phase).toBe('General');
    expect(res.dependencies.length).toBe(1);
  });

  it('returns warnings for empty input', () => {
    expect(parseMsProjectXml('').warnings.length).toBeGreaterThan(0);
    expect(parsePrimaveraXer('').warnings.length).toBeGreaterThan(0);
  });
});
