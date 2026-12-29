# Phase E verification — independent adversarial check of quantity, CRS and data integrity

This document records the Phase E independent verification of Phase D. The executable checks are in `tests/phase_e.test.ts` and the updated `tests/phase_d.test.ts`. Expected values are calculated without production geometry or quantity helpers. Inputs (alignments, profiles, assemblies, surfaces) are built with the normal constructors.

## 1. Independent reference methods

| Area | Reference method | Limit of the reference |
| --- | --- | --- |
| Tangent, circular, left/right, compound and reverse curves | Analytic length and annular-sector formulas `(theta/2) * ((R + outside)^2 - (R - inside)^2)`; left side is inside on a left curve, right side is inside on a right curve | Exact for circular arcs |
| Clothoid geometry | Independent Simpson integration of `cos(theta(u))` and `sin(theta(u))` with `theta(u) = k0*u + (k1-k0)*u^2/(2L)` (20000 steps) | Numerical; measured point deviation `1.16e-8 m` against `1e-4 m` tolerance |
| Spiral cut volume | Double integral reduced analytically to `integral (L-u) cos/sin(theta(u)) du`, composite Simpson 4800 steps | Numerical; reference differs from the earlier production-based value by `2.7e-8 m3` |
| Nonlinear terrain along alignment | Exact integral of the piecewise-linear TIN at the 5 m grid nodes, compared with independent average-end-area sums | Exact for the TIN; distinguishes TIN integral (`2334.5 m3`) from smooth parabola integral (`2333.333333 m3`) |
| Nonlinear cross-section | Analytic integral of the piecewise-linear ridge cross-section | Exact for the defined TIN |
| CRS / UTM | Independent Snyder (USGS PP 1395) Transverse Mercator series on WGS 84, written in the test | Series truncation; maximum deviation `0.000759 m` at latitude 60°, tolerance `0.002 m` |
| Reprojection atomicity | Deep state snapshots before and after deliberate failures at entity, alignment and surface stages | Compares full serialized state |

## 2. Defects discovered and fixed

Severity: High = wrong engineering quantity or geometry; Medium = stale/label risk; Low = metadata/test hygiene.

| ID | Severity | Defect and reproducible scenario | Fix | Files |
| --- | --- | --- | --- | --- |
| E1 | High | Corridor offsets were mirrored. `pointAtAlignment.normal` points left, but `leftEdge` used `-left`, `rightEdge` used `+right`, cross-section bounds used `[-left, +right]`, and the plan-area integral used `a = -left`, `b = +right`. On a tangent heading +x with left 4 m and right 2 m, `leftEdge.y` was `-4` and `rightEdge.y` was `+2`. A left-curve quarter with left 4 m/right 2 m gave `1080.663676 m2` instead of `1061.814120 m2`; a right curve gave the inverse swap. A folded inside width (left 60 m on R = 50 m) was not detected. | Use positive-left offsets consistently: edges `+left/-right`, bounds `[-right, +left]`, plan-area integral `a = -right`, `b = +left`. Fixture values updated. | `src/engine/core/corridor.ts`, `tests/fixtures/benchmark.json`, `tests/phase_d.test.ts` |
| E2 | High | BOQ published quantities from a corridor with status `error`/validation errors. A profile ending at station 40 on a 100 m alignment produced `status = error` but BOQ emitted `EW-CUT = 1400`, `EW-NET = 1400`, `PV-BASE = 105`, `CL-LENGTH = 100` with no warning. | Cross-section stops when profile elevation is unavailable. BOQ skips corridors with status `error` or validation errors and reports a warning. Reconciliation flags them. | `src/engine/core/corridor.ts`, `src/engine/core/boq.ts` |
| E3 | High | Partial terrain coverage was reported as a complete total, and a hole between station samples was silently ignored. A full-width hole from x = 20 to 30 m on stations 0/50/100 produced `cut = 1400 m3`, `status = valid`, coverage 100%. Partial boundary coverage produced a partial total in `earthwork.cutVolume`. | Check coverage at segment midpoints for average-end-area, transition-split and prismoidal segments. If any segment lacks coverage, total cut/fill are `null` and a warning is added. BOQ includes corridor warnings and emits no earthwork totals. | `src/engine/core/corridor.ts`, `src/engine/core/boq.ts` |
| E4 | High | First corridor generation stored the resolved alignment end station in `corridor.endStation`, pinning the range forever. After shortening the alignment from 100 m to 80 m, regeneration still integrated to station 100 m (`cut = 1400 m3` instead of `1120 m3`). | Keep `startStation`/`endStation` as explicit user limits (null = follow alignment endpoints) and pass the resolved range to the quantity calculation. | `src/engine/core/corridor.ts` |
| E5 | High | Alignment station equations produced duplicate/non-monotonic corridor sections and wrong volumes (e.g. stations 60, 80, 100 all mapped to x = 50 m; status was still `valid`). | Corridor generation now blocks alignments with station equations and clears derived data with a clear error. Documented as unsupported. | `src/engine/core/corridor.ts`, `docs/phase-e-verification.md` |
| E6 | Medium | BOQ used drawing-unit labels without converting corridor units. A corridor in feet inside a metre drawing produced `cut = 4593.175853 ft3` labelled as `4593.175853 m3` (true `130.064256 m3`). | BOQ converts length/area/volume from corridor units to drawing units with a warning; reconciliation converts authoritative values with the same factors. | `src/engine/core/boq.ts` |
| E7 | Medium | `setBoq` compared items without `crs`. After reprojection and BOQ regeneration, identical quantities caused a no-op, so the old-CRS BOQ stayed stale. | Include `crs` in the `setBoq` equality check. | `src/engine/core/document.ts` |
| E8 | Medium | `setUnits` scaled surfaces but left `metadata.verticalUnit`, `metadata.elevationRange` and DEM resolution unscaled. Undo snapshots did not deep-clone assemblies/corridors. | Scale surface metadata on unit change; deep-clone assemblies/corridors in `cloneState`. | `src/engine/core/document.ts` |
| E9 | Medium | Corridors could be generated from alignments/profiles/assemblies with validation errors (e.g. zero-length entity). | Block generation when `validation.ok` is false for alignment, profile or assembly. | `src/engine/core/corridor.ts` |
| E10 | Low (test) | Phase D spiral reference called production `pointAtAlignment`, so the reference was not independent. | Replaced with independent clothoid double-integral reference. Fixture and docs updated. Several test inputs that relied on the old error/coverage behavior were corrected to valid coverage. | `tests/phase_d.test.ts`, `tests/fixtures/benchmark.json`, `tests/units_crs_fixes.test.ts`, `docs/phase-d-verification.md` |
| E11 | High | A small surface hole or boundary gap entirely between station, midpoint and transition samples was not seen by midpoint sampling. Example: a 5 m by 2 m hole at x = 10..15 m between stations 0 and 50 m, with midpoint 25 m, returned a full total instead of withholding it. | Corridor generation scans TIN boundary edges and tests them against the strict interior of the corridor footprint, including segment crossings. The affected segment and total cut/fill become `null` with a warning. | `src/engine/core/corridor.ts`, `tests/phase_e.test.ts` |
| E12 | Medium | Corridors generated before the left/right orientation fix had the old mirrored convention and still matched their old source stamps after loading, so old quantities could appear current. | Added `calculationVersion` to the corridor model; successful generation writes the current version. A missing or different version makes `isCorridorStale` true. On native load, old corridors are marked `stale` with a warning and their BOQ items are blocked until both corridor and BOQ are regenerated. | `src/engine/core/corridor.ts`, `src/engine/core/boq.ts`, `tests/phase_e.test.ts` |

## 3. Independent reference results

All deviations are `actual - expected`. Tolerances are justified by the reference method or the measured discretization residual.

### 3.1 Geometry, curvature and width

| Case | Expected (independent) | Actual | Deviation | Tolerance |
| --- | ---: | ---: | ---: | ---: |
| Asymmetric crossfall cut area (left 4, right 2, c = 0.25) | 4.5 m2 | 4.5 m2 | 0 | 1e-9 |
| Asymmetric crossfall cut volume (100 m) | 450 m3 | 450 m3 | 0 | 1e-9 |
| Asymmetric crossfall plan area | 600 m2 | 600.0000000000001 m2 | 1.14e-13 | 1e-9 |
| Left curve asymmetric plan area (left 4 inside, right 2 outside) | 1061.8141200776995 m2 | 1061.8141200776997 m2 | 2.27e-13 | 1e-9 |
| Right curve asymmetric plan area (left 4 outside, right 2 inside) | 1080.6636759992384 m2 | 1080.6636759992384 m2 | 0 | 1e-9 |
| Reverse curves (tangent 100 + left 90° + right 90° + tangent 60) plan area | 1902.477796076938 m2 | 1902.4777960769384 m2 | 4.55e-13 | 1e-9 |
| Very short 1e-5 m entity length | 100.00001 m | 100.00001 m | 0 | 1e-9 |
| Very short entity plan area | 700.00007 m2 | 700.00007 m2 | 0 | 1e-9 |
| Very short entity cut volume | 700.00007 m3 | 700.00007 m3 | 0 | 1e-9 |
| Clamped width taper plan area (3–4 m, 50 m ramp to 5–6 m) | 900 m2 | 900 m2 | 0 | 1e-9 |
| Vertical thickness base volume on 0.25 crossfall | 105 m3 | 105 m3 | 0 | 1e-9 |
| Normal-thickness alternative (not used by production) | 108.231522672572 m3 | 108.231522672464 m3 (independent check) | -1.08e-10 | 1e-9 |
| Spiral end point (L=120, k: 0 to 0.01) | (115.751404777158, 23.389881974406) | (115.751404770726, 23.389881964806) | 1.16e-8 m | 1e-4 m |
| Spiral asymmetric plan area (left 3.5, right 5.25) | 1054.59375 m2 | 1054.59375 m2 | 0 | 1e-9 |
| Outside width 60 m on R=50 m left curve | 14155.090598302992 m2 | 14155.090598302992 m2 | 0 | 1e-9 |

Curvature checks: `curvatureAtAlignmentDistance` gives `+1/50` on the left curve and `-1/50` on the right curve; spiral curvature is linear with distance (0.0025 / 0.005 / 0.0075 at 30 / 60 / 90 m). Boundary points at curve joints match independent coordinates to 1e-9 m, and the reverse-curve plan area equals the sum of the analytic pieces (no gap or double count). Fold detection now rejects the inside width 60 m on R=50 m (`pavementPlanArea = null`, warning) and accepts the outside width 60 m.

**Exact integration conditions:** three-point Gauss-Legendre is exact for polynomials up to degree 5. On each piece the integrand `(b - a) - k*(b^2 - a^2)/2` is quadratic in arc length when width and curvature are linear in arc length (linear tapers and clothoid curvature), so the plan-area result is exact within a piece. This assumes station value is an affine function of distance (no station equations) and no fold. Fold detection is sampled at the three Gauss points; a fold located strictly between samples in a strongly varying width/curvature combination is not guaranteed to be detected.

### 3.2 Earthwork

| Case | Expected (independent) | Actual | Deviation | Relative | Tolerance |
| --- | ---: | ---: | ---: | ---: | ---: |
| Cut-to-fill transition between stations 30/60, crossing at 40 m: cut | 280 m3 | 280 m3 | 0 | 0 | 1e-6 |
| Same transition: fill | 630 m3 | 630 m3 | 0 | 0 | 1e-6 |
| Unequal intervals (0,7,13,30,60,61.5,90,100) cut / fill | 350 / 350 m3 | 350 / 350 m3 | 0 / 0 | 0 | 1e-6 |
| Nonlinear along-x TIN, interval 5 m cut | 2334.5 m3 (TIN exact) | 2334.5 m3 | 0 | 0 | 1e-6 |
| Nonlinear along-x TIN, interval 25 m cut | 2334.5 m3 | 2362.5 m3 | 28.0 m3 | 0.011994 | 28.1 m3 |
| Nonlinear along-x TIN, interval 50 m cut | 2334.5 m3 | 2450.0 m3 | 115.5 m3 | 0.049475 | 115.6 m3 |
| Nonlinear ridge cross-section cut area | 11.55 m2 | 11.55 m2 | 0 | 0 | 1e-6 |
| Nonlinear ridge cross-section volume | 1155 m3 | 1155 m3 | 0 | 0 | 1e-5 |
| Large elevation difference cut / fill (±1000 m) | 700000 m3 | 700000 m3 | 0 | 0 | 1e-6 |
| Very short 0.001 m corridor cut | 0.014 m3 | 0.014 m3 | 0 | 0 | 1e-9 |
| Prismoidal on linear section area cut / fill | 350 / 350 m3 | 350 / 350 m3 | 0 | 0 | 1e-6 |

The interval 25/50 m cases show average-end-area discretization error against the TIN integral. The production result equals the independent average-end-area sum applied to the same station areas to 1e-6 m3; the deviation is from longitudinal sampling, not from the cross-section integration. The TIN itself is piecewise linear, so the correct reference is `2334.5 m3`, not the smooth parabola integral `2333.333333 m3`.

Coverage tests: partial boundary coverage (`x = 0..50`) and a full-width hole (`x = 20..30`) both produce `cutVolume = null`, `fillVolume = null`, warning text `insufficient terrain coverage`, and no BOQ earthwork items. Two further tests place a 5 m × 2 m hole at `x = 10..15` and a full-height boundary gap at `x = 10..15` entirely between stations 0/50/100 and midpoint 25. Their station and midpoint samples still report full coverage, but the TIN boundary-edge check finds the gap and withholds the totals with a warning.

### 3.3 CRS, units and reprojection

| Check | Expected (independent) | Actual | Deviation | Tolerance |
| --- | --- | --- | ---: | ---: |
| UTM zone 37N (10°, 39°) | (500000, 1105412.4913010974) | (500000, 1105412.4913010783) | 1.9e-8 m | 0.002 m |
| UTM zone 37N (9.03°, 38.74°) | (471424.6278274886, 998179.07244639) | (471424.6278274887, 998179.0724463805) | 9.5e-9 m | 0.002 m |
| UTM zone 38N (10°, 41.5°) | (116189.84481591271, 1107450.0280511752) | (116189.84462357144, 1107450.0280589922) | 1.92e-4 m | 0.002 m |
| UTM zone 37S (-10°, 39°) | (500000, 8894587.508698903) | (500000, 8894587.508698922) | 1.9e-8 m | 0.002 m |
| UTM zone 33N (52.5°, 13.4°) | (391390.73133978015, 5817855.241311072) | (391390.73133995093, 5817855.24081733) | 4.94e-4 m | 0.002 m |
| UTM zone 37N (60°, 39°) | (500000, 6651411.191122183) | (500000, 6651411.190362714) | 7.59e-4 m | 0.002 m |
| Cross-zone EPSG:32637 → EPSG:32638 at 10°, 41.5° | (116189.84481591271, 1107450.0280511752) | (116189.84460351057, 1107450.0280587575) | 2.12e-4 m | 0.01 m |
| Mixed-unit assembly 10 ft + 15 ft width, 0.5 ft layer | 762 m2, 116.1288 m3 | 762.0000000000001 m2, 116.12880000000003 m3 | 1.4e-13 | 1e-9 |
| Mixed drawing/corridor units (ft corridor in m drawing) cut | 39.643585228800006 m3 | 39.643585228800006 m3 | 0 | 1e-9 |

Inverse `utmToGeographic` returns the source latitude/longitude within 1e-7°. Unsupported CRS (`EPSG:9999`) throws or blocks corridor generation with status `error` and no derived data. Coordinate warnings fire for easting 950000 and northing 12000000 in zone 37N; area-of-use warnings fire for a zone 37N coordinate derived from longitude 20°E.

**Reprojection atomicity:** failures were forced at three stages with full state snapshots:
- Entity transformation failure (longitude 200° in EPSG:4326): `ok = false`, `changed = false`, snapshot unchanged.
- Alignment transformation failure after a valid entity: dependent-object guard returned failure, snapshot unchanged (entity not committed).
- Surface transformation failure after valid entity and alignment: snapshot unchanged; corridor, BOQ and alignment untouched.

Successful reprojection EPSG:32637 → EPSG:32638 transforms entities, alignment entities (curves approximated from control points), profile, surface points/boundary, assembly tapers and criteria; regenerates the corridor; and flags the old BOQ (`generated for CRS EPSG:32637`). Regenerating the BOQ reconciles. Undo restores the pre-reprojection state and BOQ reconcile; redo returns to the reprojected state with the old BOQ stale. Reprojecting to EPSG:4326 blocks corridor quantities (error, cleared earthwork/quantities, BOQ skipped), and reprojecting back recovers a valid corridor and reconciled BOQ.

## 4. Stale-data lifecycle results

- Each independent upstream edit (alignment, profile, assembly, terrain) makes the corridor stale and the BOQ stale. BOQ generation skips the corridor with a warning; reconciliation is false; CSV, JSON and HTML exports include warning text. After corridor regeneration, the old BOQ remains stale because its values differ from the new corridor values. After BOQ regeneration, reconciliation is true and `isBoqStale()` is false.
- Deleted alignment, profile, assembly or surface: corridor and BOQ are stale/skipped; old BOQ reconciliation is false; attempted regeneration reports `error` (alignment/profile), `warning` (assembly default widths), or `insufficient-data` (surface). No corridor quantities appear in BOQ.
- Missing pavement layers: regenerated corridor has empty `layers` and correct plan area; old BOQ reconciliation fails (missing authoritative layer); new BOQ has no `PV-` items and reconciles.
- Failed regeneration (short profile): corridor status `error`, total earthwork `null`, old BOQ reconciliation false, BOQ generation blocked with validation error. Fixing the profile and regenerating corridor and BOQ restores reconciled, current quantities.
- Undo/redo restores consistent geometry, corridor staleness and BOQ reconciliation state.
- Native save/reopen preserves stale state, blocks stale quantities, and preserves current quantities after regeneration and re-save. A saved corridor with its `calculationVersion` marker removed loads as version 0, gets status `stale` and a load warning, is skipped by BOQ generation, and fails reconciliation until corridor and BOQ are regenerated.
- Explicit CRS label change (`setCrs`) marks the old BOQ stale by CRS mismatch; regenerated BOQ reconciles.
- Unsafe unit changes are refused for geographic and metre CRS; a CRS-less drawing rescales surfaces, metadata, geometry, corridor quantities and BOQ units, with undo/redo restoring the previous state.

## 5. Pavement thickness and surface-area convention

Production uses **vertical thickness**: layer volume = pavement plan area × layer thickness. It does not measure thickness normal to the pavement surface. On a 0.25 crossfall and 700 m2 plan area, a 0.15 m base is `105 m3`. If the same 0.15 m were normal thickness, the volume would be `700 * sqrt(1 + 0.25^2) * 0.15 = 108.231522672572 m3` (3.1% larger). The two definitions are not interchangeable and production does not silently interchange them. Earthwork cut/fill is computed against the proposed centerline elevation plus `crownCrossfall * offset`; pavement layer thickness is not added to the earthwork design surface.

## 6. Remaining approximations and unsupported cases

- Average-end-area volume is exact only when cross-section area is linear between stations. Nonlinear terrain along the alignment shows the measured residuals in section 3.2; they depend on station interval and are not universal precision claims.
- Prismoidal volume uses one midpoint section; accuracy depends on the area variation and TIN kinks between stations.
- Cross-section integration uses adaptive Simpson with a relative tolerance (default 0.001) and a subdivision limit. TIN triangle edges are not automatic integration breakpoints; only breaklines near a station are added. Non-convergence is reported as a section warning.
- Terrain coverage is checked at station sections and segment midpoints (and transition/prismoidal samples). In addition, corridor generation scans the TIN boundary edges (outer boundary, holes and gaps left by removed triangles) and flags any edge that enters the strict interior of the corridor footprint, so a hole or boundary gap entirely between those samples is not missed. Boundary edges that only touch the corridor edge or the start/end caps are ignored. The check uses the TIN triangles as the coverage source; a declared hole that did not remove any triangle is not a coverage gap.
- Width tapers are piecewise linear between control stations; nonlinear width residual depends on taper control spacing (measured in Phase D section 3.1).
- Alignment station equations are not supported by corridor generation and are blocked with status `error`.
- Geographic CRS planar corridor quantities are blocked with status `error`.
- Fold detection samples the three Gauss points per piece; extreme width/curvature combinations could hide a narrow fold between samples.
- Reprojection transforms circular alignment entities from control points (center/start/end) and spirals from sampled points; curvature and length are approximated locally. Non-uniform projection scale/distortion is inherent to UTM and is not a survey ground-truth adjustment.
- UTM points outside the zone area of use are transformed mathematically and flagged by warnings; they are not rejected.
- Corridors carry a calculation-version marker (`CORRIDOR_CALCULATION_VERSION = 1` for the corrected positive-left orientation). Files written before the marker existed have version 0. On load they are marked `stale`, flagged by `isCorridorStale`, excluded from BOQ generation and failed by BOQ reconciliation until the corridor and BOQ are regenerated. Old mirrored quantities are not migrated or treated as current.
- Corridor earthwork integrates the pavement width from assembly lanes/shoulders/median and width tapers. Assembly side slopes, ditches, drainage and subgrade volumes are not included in cut/fill or pavement layer volumes.
- The independent UTM reference uses a truncated Snyder series; its agreement with production is limited to about 1 mm at the tested latitudes, with a 2 mm test tolerance.

## 7. Files changed in Phase E

| File | Reason |
| --- | --- |
| `src/engine/core/corridor.ts` | Positive-left offset convention (E1), station-equation guard (E5), validation-error guard (E9), profile-elevation early return (E2), midpoint coverage checks and incomplete-coverage totals (E3), preserve automatic station range (E4), TIN boundary-edge gap check between samples (E11), calculation version marker (E12) |
| `src/engine/core/boq.ts` | Skip error corridors (E2), corridor-to-drawing unit conversion and reconciliation conversion (E6), corridor warnings in BOQ, corridor status flags in reconciliation, stale message includes calculation version (E12) |
| `src/engine/core/document.ts` | Include `crs` in `setBoq` equality (E7), scale surface metadata on `setUnits` (E8), deep-clone assemblies/corridors in undo snapshots (E8) |
| `tests/phase_e.test.ts` | New independent Phase E verification suite (34 tests), including a small hole and a boundary gap between coverage samples, and stale pre-version corridor loading |
| `tests/phase_d.test.ts` | Independent spiral reference (E10), corrected edge orientation expectation (E1), corrected surface coverage input |
| `tests/fixtures/benchmark.json` | Corrected asymmetric plan-area values (E1), spiral plan-area value, spiral reference volume (E10), nonlinear taper reference (E1) |
| `tests/units_crs_fixes.test.ts` | Profile length and surface now form a valid corridor input after E2 |
| `docs/phase-d-verification.md` | Corrected formulas/values (E1, E10), updated limits |
| `docs/phase-e-verification.md` | This report |

## 8. Verification runs and qualification boundary

- `npx tsc --noEmit`: passed (exit 0).
- `npx vitest run`: 41 test files, 514 tests passed (including 34 Phase E tests and 19 Phase D tests).
- `npm run build`: passed (`tsc --noEmit && vite build`, 297 modules, existing chunk-size warning for chunks over 500 kB).

These are controlled software verification checks against independent analytic and numerical references. They do **not** constitute professional engineering qualification, certification, a licensed-engineer review, or equivalence to Civil 3D or any other commercial corridor package. Survey control, local projection/datum requirements and licensed design review remain necessary before construction use.
