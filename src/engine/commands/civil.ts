/** Phase 7 commands: horizontal alignments and vertical profiles. */
import type { Vec2 } from '../core/vec';
import type { CommandDef } from './types';

function parsePointList(text: string): Vec2[] | null {
  const parts = text.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out: Vec2[] = [];
  for (const p of parts) {
    const nums = p.split(/[\s,]+/).map(Number);
    if (nums.length < 2 || !Number.isFinite(nums[0]) || !Number.isFinite(nums[1])) return null;
    out.push({ x: nums[0], y: nums[1] });
  }
  return out;
}

export const CIVIL_COMMANDS: CommandDef[] = [
  {
    name: 'CIVIL',
    title: 'Civil design workspace',
    aliases: ['CIVILDESIGN', 'CIVILS'],
    group: 'civil',
    description: 'Open the civil design workspace: horizontal alignments and vertical profiles.',
    async run(api) {
      const doc = api.doc;
      const alignments = api.alignments();
      const profiles = api.profiles();
      api.log(`Civil design: drawing "${doc.state.name}", CRS ${doc.state.crs ?? 'not set'}, units "${doc.state.units}".`);
      api.log(
        alignments.length
          ? `Alignments (${alignments.length}): ${alignments.map((a) => `${a.name} (${a.entities.length} entities, ${a.validation.ok ? 'valid' : 'errors'})`).join('; ')}.`
          : 'No alignments yet. Use ALIGNMENT to create one.',
      );
      api.log(
        profiles.length
          ? `Vertical profiles (${profiles.length}): ${profiles.map((p) => `${p.name} (${p.alignmentId ?? 'no alignment'})`).join('; ')}.`
          : 'No vertical profiles yet. Use VPROFILE to create one.',
      );
      api.openCivil();
    },
  },
  {
    name: 'ALIGNMENT',
    title: 'Horizontal alignment',
    aliases: ['ALIGN', 'HALIGN'],
    group: 'civil',
    description: 'Create, list or remove a horizontal alignment from drawing points.',
    async run(api) {
      const doc = api.doc;
      const list = api.alignments();
      api.log(
        list.length
          ? `Alignments (${list.length}): ${list.map((a, i) => `[${i + 1}] ${a.name} (${a.entities.length} entities, validation ${a.validation.ok ? 'passed' : 'errors'})`).join('; ')}.`
          : 'No alignments in this drawing.',
      );
      const choice = (await api.promptString('Action: [N]ew from points, [D]elete — or Enter to finish:', { default: '' })).trim().toLowerCase();
      if (!choice) return;
      if (choice === 'n' || choice === 'new') {
        const ptsRaw = await api.promptString('Alignment vertices as "x,y; x,y; ..." (drawing coordinates):');
        const pts = parsePointList(ptsRaw);
        if (!pts || pts.length < 2) {
          api.log('Invalid alignment. Use at least two x,y pairs separated by ";".', 'error');
          return;
        }
        const name = await api.promptString('Alignment name:', { default: `Alignment ${list.length + 1}` });
        const res = api.createAlignmentFromPoints(name, pts);
        if (!res.ok) api.log(res.error ?? 'Alignment creation failed.', 'error');
        return;
      }
      if (choice === 'd' || choice === 'delete') {
        const pick = await api.promptString('Alignment name or id:');
        const key = pick.trim().toLowerCase();
        const a = list.find((x) => x.id === pick.trim() || x.name.toLowerCase() === key);
        if (!a) {
          api.log(`Alignment "${pick.trim()}" not found.`, 'error');
          return;
        }
        const ok = api.deleteAlignment(a.id);
        if (!ok) api.log('Alignment removal failed.', 'error');
        return;
      }
      api.log('Unknown action.', 'warn');
    },
  },
  {
    name: 'VPROFILE',
    title: 'Vertical profile',
    aliases: ['VPROF', 'VERTICAL'],
    group: 'civil',
    description: 'Create, list or remove a vertical profile linked to a horizontal alignment.',
    async run(api) {
      const doc = api.doc;
      const list = api.profiles();
      const alignments = api.alignments();
      api.log(
        list.length
          ? `Vertical profiles (${list.length}): ${list.map((p, i) => `[${i + 1}] ${p.name} (alignment ${p.alignmentId ?? 'none'})`).join('; ')}.`
          : 'No vertical profiles in this drawing.',
      );
      const choice = (await api.promptString('Action: [N]ew, [G]rade, [C]urve, [E]xtract existing, [K] check, [D]elete — or Enter:', { default: '' })).trim().toLowerCase();
      if (!choice) return;
      if (choice === 'n' || choice === 'new') {
        if (!alignments.length) {
          api.log('Create a horizontal alignment first (ALIGNMENT).', 'warn');
          return;
        }
        const names = alignments.map((a) => a.name).join(', ');
        const pick = await api.promptString(`Alignment [${alignments[0].name}] (${names}):`, { default: alignments[0].name });
        const a = alignments.find((x) => x.name.toLowerCase() === pick.trim().toLowerCase() || x.id === pick.trim());
        if (!a) {
          api.log(`Alignment "${pick.trim()}" not found.`, 'error');
          return;
        }
        const name = await api.promptString('Vertical profile name:', { default: `Profile ${list.length + 1}` });
        const res = api.createVerticalProfileForAlignment(name, a.id);
        if (!res.ok) api.log(res.error ?? 'Profile creation failed.', 'error');
        return;
      }
      if (choice === 'g' || choice === 'grade') {
        const profiles = api.profiles();
        if (!profiles.length) { api.log('No profiles.', 'warn'); return; }
        const pp = await api.promptString(`Profile [${profiles[0].name}]:`, { default: profiles[0].name });
        const p = profiles.find((x) => x.name.toLowerCase() === pp.trim().toLowerCase() || x.id === pp.trim());
        if (!p) { api.log('Profile not found.', 'error'); return; }
        const ss = await api.promptString('Start station:');
        const se = await api.promptString('Start elevation:');
        const es = await api.promptString('End station:');
        const gr = await api.promptString('Grade (%):');
        const res = api.addGradeToProfile(p.id, Number(ss), Number(se), Number(es), Number(gr));
        if (!res.ok) api.log(res.error ?? 'Grade add failed.', 'error');
        return;
      }
      if (choice === 'c' || choice === 'curve') {
        const profiles = api.profiles();
        if (!profiles.length) { api.log('No profiles.', 'warn'); return; }
        const pp = await api.promptString(`Profile [${profiles[0].name}]:`, { default: profiles[0].name });
        const p = profiles.find((x) => x.name.toLowerCase() === pp.trim().toLowerCase() || x.id === pp.trim());
        if (!p) { api.log('Profile not found.', 'error'); return; }
        const pviS = await api.promptString('PVI station:');
        const pviE = await api.promptString('PVI elevation:');
        const gi = await api.promptString('Incoming grade (%):');
        const go = await api.promptString('Outgoing grade (%):');
        const len = await api.promptString('Curve length:');
        const res = api.addVerticalCurveToProfile(p.id, Number(pviS), Number(pviE), Number(gi), Number(go), Number(len));
        if (!res.ok) api.log(res.error ?? 'Vertical curve add failed.', 'error');
        return;
      }
      if (choice === 'e' || choice === 'extract') {
        const alignments = api.alignments();
        const surfaces = api.surfaces();
        if (!alignments.length || !surfaces.length) { api.log('Need an alignment and a surface.', 'warn'); return; }
        const an = await api.promptString(`Alignment [${alignments[0].name}]:`, { default: alignments[0].name });
        const a = alignments.find((x) => x.name.toLowerCase() === an.trim().toLowerCase() || x.id === an.trim());
        if (!a) { api.log('Alignment not found.', 'error'); return; }
        const sn = await api.promptString(`Surface [${surfaces[0].name}]:`, { default: surfaces[0].name });
        const s = surfaces.find((x) => x.name.toLowerCase() === sn.trim().toLowerCase() || x.id === sn.trim());
        if (!s) { api.log('Surface not found.', 'error'); return; }
        const iv = await api.promptString('Sampling interval:', { default: '5' });
        const name = await api.promptString('Profile name:', { default: `Existing ground ${api.profiles().length + 1}` });
        const res = api.extractExistingProfile(a.id, s.id, Number(iv), name);
        if (!res.ok) api.log(res.error ?? 'Extraction failed.', 'error');
        return;
      }
      if (choice === 'k' || choice === 'check') {
        const profiles = api.profiles();
        if (!profiles.length) { api.log('No profiles.', 'warn'); return; }
        const pp = await api.promptString(`Profile [${profiles[0].name}]:`, { default: profiles[0].name });
        const p = profiles.find((x) => x.name.toLowerCase() === pp.trim().toLowerCase() || x.id === pp.trim());
        if (!p) { api.log('Profile not found.', 'error'); return; }
        api.checkProfileCriteria(p.id);
        return;
      }
      if (choice === 'd' || choice === 'delete') {
        const pick = await api.promptString('Profile name or id:');
        const key = pick.trim().toLowerCase();
        const p = list.find((x) => x.id === pick.trim() || x.name.toLowerCase() === key);
        if (!p) {
          api.log(`Profile "${pick.trim()}" not found.`, 'error');
          return;
        }
        const ok = api.deleteProfile(p.id);
        if (!ok) api.log('Profile removal failed.', 'error');
        return;
      }
      api.log('Unknown action.', 'warn');
    },
  },
  {
    name: 'ALIGNMENTCURVE',
    title: 'Insert circular curve',
    aliases: ['ACURVE', 'ALNCURVE'],
    group: 'civil',
    description: 'Insert a circular curve between two tangent segments of an alignment.',
    async run(api) {
      const alignments = api.alignments();
      if (!alignments.length) { api.log('No alignments in this drawing.', 'warn'); return; }
      const pick = await api.promptString(`Alignment [${alignments[0].name}]:`, { default: alignments[0].name });
      const a = alignments.find((x) => x.name.toLowerCase() === pick.trim().toLowerCase() || x.id === pick.trim());
      if (!a) { api.log(`Alignment "${pick.trim()}" not found.`, 'error'); return; }
      for (let i = 0; i < a.entities.length - 1; i++) {
        const e0 = a.entities[i];
        const e1 = a.entities[i + 1];
        if (e0.kind === 'tangent' && e1.kind === 'tangent') api.log(`Junction ${i + 1}: tangent ${e0.id} -> tangent ${e1.id}`);
      }
      const jRaw = await api.promptString('Junction number (tangent-to-tangent):');
      const junction = Number(jRaw) - 1;
      if (!Number.isInteger(junction) || junction < 0 || junction >= a.entities.length - 1) {
        api.log('Invalid junction number.', 'error');
        return;
      }
      const rRaw = await api.promptString('Radius:');
      const radius = Number(rRaw);
      const res = api.insertCircularCurve(a.id, junction, radius);
      if (!res.ok) api.log(res.error ?? 'Circular curve insertion failed.', 'error');
    },
  },
  {
    name: 'ALIGNMENTSPIRAL',
    title: 'Insert spiral transition',
    aliases: ['ASPIRAL', 'ALNSPIRAL'],
    group: 'civil',
    description: 'Insert a clothoid spiral between a tangent and a circular curve.',
    async run(api) {
      const alignments = api.alignments();
      if (!alignments.length) { api.log('No alignments in this drawing.', 'warn'); return; }
      const pick = await api.promptString(`Alignment [${alignments[0].name}]:`, { default: alignments[0].name });
      const a = alignments.find((x) => x.name.toLowerCase() === pick.trim().toLowerCase() || x.id === pick.trim());
      if (!a) { api.log(`Alignment "${pick.trim()}" not found.`, 'error'); return; }
      for (let i = 0; i < a.entities.length - 1; i++) {
        const e0 = a.entities[i];
        const e1 = a.entities[i + 1];
        if (e0.kind === 'tangent' && e1.kind === 'circular') {
          api.log(`Junction ${i + 1}: ${e0.kind} ${e0.id} -> ${e1.kind} ${e1.id}`);
        }
      }
      const jRaw = await api.promptString('Junction number (tangent-to-curve or curve-to-tangent):');
      const junction = Number(jRaw) - 1;
      if (!Number.isInteger(junction) || junction < 0 || junction >= a.entities.length - 1) {
        api.log('Invalid junction number.', 'error');
        return;
      }
      const res = api.insertSpiralAtJunction(a.id, junction);
      if (!res.ok) api.log(res.error ?? 'Spiral insertion failed.', 'error');
    },
  },
  {
    name: 'CIVILCRITERIA',
    title: 'Civil design criteria',
    aliases: ['CRITERIA', 'CIVILCRIT'],
    group: 'civil',
    description: 'Create or check configurable civil design criteria.',
    async run(api) {
      const list = api.criteria();
      api.log(list.length ? `Criteria (${list.length}): ${list.map((c) => c.name).join(', ')}.` : 'No criteria profiles yet.');
      const choice = (await api.promptString('Action: [N]ew, [C]heck alignment, [P] check profile — or Enter:', { default: '' })).trim().toLowerCase();
      if (!choice) return;
      if (choice === 'n' || choice === 'new') {
        const name = await api.promptString('Criteria name:', { default: `Criteria ${list.length + 1}` });
        const minR = await api.promptString('Minimum horizontal radius (blank = none):', { default: '' });
        const warnR = await api.promptString('Warning radius threshold (blank = none):', { default: '' });
        const minG = await api.promptString('Minimum grade % (blank = none):', { default: '' });
        const maxG = await api.promptString('Maximum grade % (blank = none):', { default: '' });
        const res = api.createCriteria(name, {
          minHorizontalRadius: minR.trim() ? Number(minR) : null,
          minHorizontalRadiusWarning: warnR.trim() ? Number(warnR) : null,
          minGradePercent: minG.trim() ? Number(minG) : null,
          maxGradePercent: maxG.trim() ? Number(maxG) : null,
        });
        if (!res.ok) api.log(res.error ?? 'Criteria creation failed.', 'error');
        return;
      }
      if (choice === 'c' || choice === 'check') {
        const alignments = api.alignments();
        if (!alignments.length) { api.log('No alignments.', 'warn'); return; }
        const pick = await api.promptString(`Alignment [${alignments[0].name}]:`, { default: alignments[0].name });
        const a = alignments.find((x) => x.name.toLowerCase() === pick.trim().toLowerCase() || x.id === pick.trim());
        if (!a) { api.log('Alignment not found.', 'error'); return; }
        api.checkAlignmentCriteria(a.id);
        return;
      }
      if (choice === 'p' || choice === 'profile') {
        const profiles = api.profiles();
        if (!profiles.length) { api.log('No profiles.', 'warn'); return; }
        const pick = await api.promptString(`Profile [${profiles[0].name}]:`, { default: profiles[0].name });
        const p = profiles.find((x) => x.name.toLowerCase() === pick.trim().toLowerCase() || x.id === pick.trim());
        if (!p) { api.log('Profile not found.', 'error'); return; }
        api.checkProfileCriteria(p.id);
        return;
      }
      api.log('Unknown action.', 'warn');
    },
  },
  {
    name: 'ASSEMBLY',
    title: 'Road assembly',
    aliases: ['ROADASSEMBLY', 'ASSEMBLY'],
    group: 'civil',
    description: 'Create, list or remove a road assembly definition.',
    async run(api) {
      const list = api.assemblies();
      api.log(list.length ? `Assemblies (${list.length}): ${list.map((a) => a.name).join(', ')}.` : 'No road assemblies yet.');
      const choice = (await api.promptString('Action: [N]ew, [D]elete — or Enter:', { default: '' })).trim().toLowerCase();
      if (!choice) return;
      if (choice === 'n' || choice === 'new') {
        const name = await api.promptString('Assembly name:', { default: `Assembly ${list.length + 1}` });
        const res = api.createAssembly(name, {});
        if (!res.ok) api.log(res.error ?? 'Assembly creation failed.', 'error');
        return;
      }
      if (choice === 'd' || choice === 'delete') {
        const pick = await api.promptString('Assembly name or id:');
        const a = list.find((x) => x.id === pick.trim() || x.name.toLowerCase() === pick.trim().toLowerCase());
        if (!a) { api.log('Assembly not found.', 'error'); return; }
        const ok = api.deleteAssembly(a.id);
        if (!ok) api.log('Assembly removal failed.', 'error');
        return;
      }
      api.log('Unknown action.', 'warn');
    },
  },
  {
    name: 'CORRIDOR',
    title: 'Road corridor',
    aliases: ['ROADCORRIDOR'],
    group: 'civil',
    description: 'Create, list or remove a road corridor.',
    async run(api) {
      const list = api.corridors();
      api.log(list.length ? `Corridors (${list.length}): ${list.map((c) => c.name).join(', ')}.` : 'No road corridors yet.');
      const choice = (await api.promptString('Action: [N]ew, [G]enerate, [D]elete — or Enter:', { default: '' })).trim().toLowerCase();
      if (!choice) return;
      if (choice === 'n' || choice === 'new') {
        const name = await api.promptString('Corridor name:', { default: `Corridor ${list.length + 1}` });
        const res = api.createCorridor(name, {});
        if (!res.ok) api.log(res.error ?? 'Corridor creation failed.', 'error');
        return;
      }
      if (choice === 'g' || choice === 'generate') {
        const pick = await api.promptString(`Corridor [${list[0]?.name}]:`, { default: list[0]?.name ?? '' });
        const c = list.find((x) => x.id === pick.trim() || x.name.toLowerCase() === pick.trim().toLowerCase());
        if (!c) { api.log('Corridor not found.', 'error'); return; }
        const res = api.generateCorridor(c.id);
        if (!res.ok) api.log(res.error ?? 'Corridor generation failed.', 'error');
        return;
      }
      if (choice === 'd' || choice === 'delete') {
        const pick = await api.promptString('Corridor name or id:');
        const c = list.find((x) => x.id === pick.trim() || x.name.toLowerCase() === pick.trim().toLowerCase());
        if (!c) { api.log('Corridor not found.', 'error'); return; }
        const ok = api.deleteCorridor(c.id);
        if (!ok) api.log('Corridor removal failed.', 'error');
        return;
      }
      api.log('Unknown action.', 'warn');
    },
  },
];
