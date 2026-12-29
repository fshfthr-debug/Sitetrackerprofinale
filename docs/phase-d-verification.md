# Phase D verification — quantity accuracy and engineering data integrity

This document records the reference methods, expected values, measured deviations and limits for Phase D. The executable checks are in `tests/phase_d.test.ts`, `tests/road_benchmark_e2e.test.ts` and `tests/fixtures/benchmark.json`.

## 1. Authoritative quantity source

A corridor now stores its derived quantities in `corridor.quantities`:

- `centerlineLength` from alignment station distance (`alignmentLengthBetweenStations`).
- `pavementPlanArea` from analytic curvature integration:
  `area = integral[(b - a) - k*(b^2 - a^2)/2] ds`. Positive offset is to the left of travel, so the right edge is `a = -right` and the left edge is `b = +left`.
  Three-point Gauss-Legendre integration is exact for linear width and linear spiral curvature.
- One volume per pavement layer: `pavementPlanArea * layer.thickness`.

Earthwork stays in `corridor.earthwork` (average end area). BOQ generation reads these two corridor results. Legacy chord calculations are used only for old corridors without stored quantities, and a warning is added. Stale corridors are skipped by default (`allowStaleCorridors` is opt-in).

Assemblies can carry a station-based list of width tapers (`RoadAssembly.widthTapers`). Each taper entry gives a station and left/right half-widths. Corridor generation uses linear interpolation between taper entries and clamps to the first and last entry outside them. Taper stations become critical corridor stations, so section widths, earthwork areas, edge geometry and pavement plan area all follow the same taper widths.

BOQ reconciliation (`reconcileBoq`) compares every corridor item with the active corridor value, checks missing layers and stale corridors, and checks CRS/unit consistency and BOQ generation CRS. Warnings are included in CSV, JSON and HTML exports.

## 2. Phase C benchmark: before and after

| Check | Before | After | Change |
| --- | ---: | ---: | ---: |
| BOQ cut volume (m3) | 11516.223026 | 11516.213236856265 | -0.009789143735 m3 |
| Centerline length (m) | 178.03458805590122 (station chord polyline) | 178.53981633974485 (alignment distance) | +0.505228283844 m |
| Pavement plan area (m2) | chord-based approximation | 1249.7787143782139 | exact for 7 m width over 178.539816 m |

The cut-volume difference was caused by the BOQ using a separate theoretical value instead of the corridor earthwork result. The corridor result equals the independent integral `7 * (11*L - 0.01*L^2)` with `L = 178.53981633974485`, because station intervals do not change the integral for linear section areas.

Pavement plan area and layer volume use the exact curved area and do not depend on the station interval.

## 3. Phase D benchmark results

Fixture tolerance is `1e-6` for all listed numeric values. Deviations below are `actual - expected` from the test log.

| Case | Reference method | Expected | Actual | Deviation |
| --- | --- | ---: | ---: | ---: |
| Multiple curves, length (m) | 100 + 50 + 60 tangents + 2 * (pi/2)*50 | 367.0796326794897 | 367.0796326794897 | 0 |
| Multiple curves, plan area (m2) | width * exact length | 2569.5574287564277 | 2569.55742875643 | 2.3e-12 |
| Base layer volume (m3) | exact plan area * 0.15 | 385.43361431346415 | 385.4336143134645 | 3.4e-13 |
| Wearing layer volume (m3) | exact plan area * 0.05 | 128.4778714378214 | 128.4778714378215 | 1.1e-13 |
| Asymmetric widths, length (m) | 100 + (pi/2)*50 | 178.53981633974485 | 178.53981633974485 | 0 |
| Asymmetric widths, plan area (m2) | 7*100 + (pi/4)*((50+5.25)^2 - (50-3.5)^2) | 1574.2498023497906 | 1574.249802349791 | 4.5e-13 |
| Non-flat terrain, intervals 10/20/25/50 m, cut (m3) | independent linear area integration | 525 | 525 (max deviation 1.1e-13) | <= 1.1e-13 |
| Non-flat terrain, fill (m3) | independent linear area integration | 525 | 525 | 0 |
| Non-flat terrain, plan area (m2) | 7 * 100 | 700 | 700 | 0 |
| Cut-to-fill transition, intervals 25/50/100 m, cut (m3) | 7 * 2 * 50 / 2 | 350 | 350 | 0 |
| Cut-to-fill transition, fill (m3) | 7 * 2 * 50 / 2 | 350 | 350 | 0 |
| Profile in feet, fill (m3) | (20*0.3048 - 5) * 7 * 100 | 767.2 | 767.2000000000002 | 1.1e-13 |
| Surface in feet, cut (m3) | (20*0.3048) * 7 * 100 | 4267.2 | 4267.200000000001 | 9.1e-13 |

The unit-mismatch cases record an explicit conversion warning in the corridor. Cross-object conversion uses the exact factor 1 ft = 0.3048 m. Geographic CRS and mismatched CRS objects are blocked with status `error` and no derived quantities.

### 3.1 Measured residual-error benchmarks where no exact solution exists

The following benchmarks measure the discretization residual of the calculation method against an independent reference. They do not have a closed-form exact result for the method output. Deviations are `actual - reference` from `tests/phase_d.test.ts`. Tolerances are set just above the measured residual for each geometry and station interval. They are not universal precision limits.

**Curved alignment over non-flat terrain** — 100 m tangent plus 90 deg circular curve (R = 50 m), width 7 m, road elevation 0 m, terrain plane `z = 6 + 0.02 x + 0.03 y`, all cut. Reference method: exact integral of `width * depth` along the tangent and arc. Reference cut volume = 9947.89778659303 m3; reference fill volume = 0 m3.

| Station interval (m) | Actual cut (m3) | Deviation (m3) | Tolerance (m3) |
| ---: | ---: | ---: | ---: |
| 5 | 9948.053390869536 | 0.155604276505 | 0.16 |
| 10 | 9948.528351479501 | 0.630564886470 | 0.65 |
| 20 | 9950.409193048246 | 2.511406455215 | 2.6 |
| 50 | 9968.813531567439 | 20.915744974409 | 21 |

**Varying cross-section area** — straight 100 m alignment, width 7 m, road elevation 0 m, terrain plane `z = 1 - 0.02 x + 0.1 y`. Sections change from all cut, to mixed cut/fill, to all fill along the alignment. Reference method: exact analytic integration of the piecewise linear and quadratic cross-section area. Reference cut volume = reference fill volume = 182.14583333333334 m3.

| Station interval (m) | Actual cut (m3) | Cut deviation (m3) | Actual fill (m3) | Fill deviation (m3) | Tolerance (m3) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 182.4375 | 0.291667 | 182.4375 | 0.291667 | 0.3 |
| 10 | 183.37630208333337 | 1.230469 | 183.37630208333337 | 1.230469 | 1.25 |
| 20 | 184.501953125 | 2.356120 | 184.501953125 | 2.356120 | 2.4 |
| 50 | 205.625 | 23.479167 | 205.625 | 23.479167 | 24 |

**Spiral alignment over non-flat terrain** — clothoid spiral length 120 m, start curvature 0 and end curvature 0.01 1/m, width 7 m, road elevation 0 m, terrain plane `z = 5 + 0.01 x + 0.015 y`, all cut. Reference method: independent clothoid geometry from `theta(u) = k0*u + (k1-k0)*u^2/(2L)`. The double integral is reduced analytically to `7 * (5L + 0.01 * integral (L-u) cos(theta) du + 0.015 * integral (L-u) sin(theta) du)` and integrated with composite Simpson (4800 subintervals). Reference cut volume = 4772.647510140006 m3. The earlier value 4772.64751011295 used production `pointAtAlignment` for the reference and was replaced in Phase E.

| Station interval (m) | Actual cut (m3) | Deviation (m3) | Tolerance (m3) |
| ---: | ---: | ---: | ---: |
| 10 | 4773.039914204357 | 0.392404064351 | 0.4 |
| 20 | 4774.219876775955 | 1.572366635949 | 1.6 |
| 30 | 4776.195620993029 | 3.548110853023 | 3.6 |
| 60 | 4787.059315261389 | 14.411805121384 | 14.5 |

**Spiral pavement plan area** — same 120 m clothoid spiral, left half-width 3.5 m and right half-width 5.25 m. Reference method: left-turn spiral with positive offset to the left: `width * L - (integral of curvature) * (left^2 - right^2) / 2` = 1054.59375 m2, exact for linear curvature. Actual = 1054.59375 m2; deviation = 0 m2; tolerance = 1e-6 m2.

**Nonlinear width tapers through corridor generation** — quarter-turn alignment (100 m tangent plus 90 deg circular curve, R = 50 m) with `left(s) = 3.5 + 0.4 sin(pi s / L)` and `right(s) = 5.25 + 0.75 cos(pi s / L)`. The profile is sampled into assembly width taper control points at each listed spacing. Normal corridor generation interpolates the tapers linearly and adds the taper stations as critical stations. Reference plan area = 1614.22200493058 m2, from independent composite Simpson integration of the curvature area integrand at 200000 steps.

| Taper control spacing (m) | Actual plan area (m2) | Deviation (m2) | Tolerance (m2) |
| ---: | ---: | ---: | ---: |
| 20 | 1613.7865196502623 | -0.435485280318 | 0.55 |
| 10 | 1614.1136008980613 | -0.108404032519 | 0.14 |
| 5 | 1614.195158118676 | -0.026846811904 | 0.035 |
| 2 | 1614.2178010577277 | -0.004203872852 | 0.0055 |

The residual comes from linear interpolation between taper control points. It falls by about four times when the taper spacing is halved. The test also checks that taper stations become corridor sections, that section widths and left edge geometry use the taper width, and that invalid taper widths fail assembly validation.

In all three earthwork benchmarks the residual decreases as the station interval decreases, consistent with second-order average-end-area discretization. The residual comes from station sampling. The width and curvature formulas used in each benchmark match the reference model.

## 4. Data integrity checks

Verified by `tests/phase_d.test.ts`:

- Alignment edit: corridor is stale, BOQ generation skips it, and the old BOQ is flagged stale. After corridor regeneration, the old BOQ is still flagged because its quantities differ from the new corridor values; exported reports contain the reconciliation warning.
- Profile edit, assembly edit and terrain edit: the BOQ is flagged stale until the corridor and BOQ are regenerated; regenerated values match the independent expected values.
- Save and reopen: corridor quantities, BOQ values, units and warnings are preserved, and the reopened BOQ reconciles.
- Reprojection: entities, alignments, profiles, assemblies, criteria, surfaces and corridors are transformed/regenerated in one atomic operation. Saved BOQ items carry their generation CRS, so an old-projection BOQ is flagged stale and disclosed until regenerated. Failure to transform any dependent object aborts the whole operation with no changes.
- Units: changing units on a CRS-less drawing rescales geometry and all derived quantities/BOQ unit labels, including assembly width taper stations and widths. Changing units on a metre CRS to non-metre units is refused because it would make coordinates incompatible with the CRS. Geographic CRS unit changes are refused.
- Width tapers: taper entries survive native save/reopen, corridor and BOQ quantities reconcile after reopen, and editing a taper makes the corridor and BOQ stale until both are regenerated.
- Geographic and incompatible CRS corridors are blocked.

## 5. Limits and remaining engineering risks

- Average-end-area volume is exact only when the cross-section area varies linearly between stations. For curved alignments, nonlinear terrain or rapidly changing cross-sections, the result depends on station interval; the measured residuals are recorded in section 3.1 and bound only those benchmark geometries and intervals.
- Pavement plan area is exact for linear width and linear curvature, including linear width tapers. A nonlinear width profile is represented by piecewise linear assembly width tapers; its residual depends on taper control spacing and is measured in section 3.1.
- Corridor earthwork sections outside terrain coverage are not integrated. Coverage is sampled at station cross-sections and segment midpoints; small holes or boundary gaps entirely between samples can still be missed. See `docs/phase-e-verification.md`.
- Station equations are not supported by corridor generation and are blocked with an error because displayed station values are not one-to-one with distance along the alignment.
- Positive offset in corridor geometry is to the left of travel. Corridors generated before the Phase E orientation fix with asymmetric widths should be regenerated; stored quantities are not silently migrated.
- Reprojection approximates circular and spiral alignment entities from transformed control points; curvature between those points is local. Projection scale distortion is inherent to UTM and is not a ground-truth survey adjustment.
- UTM coordinates far outside the zone latitude/longitude range are transformed mathematically but are flagged only by coordinate-range warnings; check the zone and control points.
- Mixed-unit conversion is explicit and warned, but a project should use consistent units. Non-metre units with a metre CRS remain flagged.
- These checks compare against independent numerical/analytic references in the test suite. They are not a substitute for review by a licensed civil engineer, check against survey control, or validation against a separate licensed corridor design package.
