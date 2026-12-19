'use strict';

/**
 * The Nefas Silk reference project.
 *
 * Why it exists: every module in SiteTrackerPro is only convincing with real records behind it,
 * and a presenter should never have to type coordinates on stage. This module writes one
 * complete, realistic Addis Ababa project — control network, earthworks, GIS workspace, footprint
 * polygon, georeferencing fit, take-off, progress, risk checks and activity history — into the
 * tables the application already has.
 *
 * It deliberately introduces no schema of its own. Anything the current product cannot store
 * (a supplier invoice register, VAT/WHT fields, a Ministry of Revenue audit) is simply not seeded.
 *
 * Seeding is idempotent: a second run finds the project by name for the same account, clears its
 * child records and writes the same fixture again, so a rehearsal never leaves duplicates behind.
 */

const { calculateEarthworksVolumes } = require('./earthworks');
const market = require('./market-prices');
const paymentCertificates = require('./payment-certificates');
const { NEFAS_SILK_SCHEDULE } = require('./demo-schedule');
// The twin's own level naming and elevations, so the demo's floors are the floors it draws.
const { planStoreyRows } = require('./twin-progress');

const DEMO_PROJECT = Object.freeze({
  name: 'NEFAS SILK MIXED-USE G+6',
  description:
    'G+6 commercial and residential mixed-use building in Nefas Silk Lafto (Lebu/Jemo corridor), ' +
    'Addis Ababa. Reference project for the full lifecycle: survey control, terrain, cut & fill, ' +
    'GIS footprint, georeferencing, take-off, progress and payment assurance.',
  location: 'Addis Ababa, Nefas Silk Lafto',
  budget: 85000000,
  timeline: '18 months',
  crs: 'EPSG:32637'
});

// The 60 m × 40 m building pad. Longitude spans 111,320·cos(8.9485°) ≈ 110,050 m per degree,
// so 60 m is 0.000545°; latitude 40 m is 0.000362°. Both edges are derived, not eyeballed.
const CONTROL_POINTS = Object.freeze([
  {
    name: 'NSL-BM-01',
    latitude: 8.9485,
    longitude: 38.7324,
    benchmarkElevation: 2355.0,
    groundLevel: 2350.0,
    floorLevel: 2351.0,
    foundationDepth: 2.5,
    buildingFootprint: 2400,
    isBenchmark: true
  },
  {
    name: 'NSL-BM-02',
    latitude: 8.9485,
    longitude: 38.732945,
    benchmarkElevation: 2355.0,
    isBenchmark: false
  },
  {
    name: 'NSL-BM-03',
    latitude: 8.948862,
    longitude: 38.7324,
    benchmarkElevation: 2355.0,
    isBenchmark: false
  }
]);

const VERTICAL_DATUM = 'Project benchmark as recorded';

const SITE_POLYGON = Object.freeze({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        name: 'Nefas Silk G+6 Building Pad',
        subcity: 'Nefas Silk Lafto',
        area_m2: 2400,
        target_elevation_m: 2351.0
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [38.7324, 8.9485],
            [38.732945, 8.9485],
            [38.732945, 8.948862],
            [38.7324, 8.948862],
            [38.7324, 8.9485]
          ]
        ]
      }
    }
  ]
});

// Model space is local metres: BM-01 at the origin, BM-02 along +east, BM-03 along +north.
const ALIGNMENT = Object.freeze([
  { name: 'NSL-BM-01', modelEast: 0, modelNorth: 0, modelUp: 0 },
  { name: 'NSL-BM-02', modelEast: 60, modelNorth: 0, modelUp: 0 },
  { name: 'NSL-BM-03', modelEast: 0, modelNorth: 40, modelUp: 0 }
]);

// The building the twin draws. Its frame is the alignment network's: origin at NSL-BM-01, +east
// along BM-01 → BM-02, +north along BM-01 → BM-03, metres throughout. The footprint below is this
// same outline carried into longitude and latitude by those three points, so the model and the
// surveyed pad cannot drift apart.
const BUILDING = Object.freeze({
  widthM: 60,
  depthM: 40,
  totalStoreys: 7, // G + 6, as the project name says
  typicalStoreyHeightM: 3.2,
  wallThicknessM: 0.4,
  fileName: 'nefas-silk-building.gltf',
  fileType: 'model/gltf+json'
});

const TAKEOFF = Object.freeze([
  { component: 'Substructure — OPC 42.5R cement', materialType: 'Dangote OPC 42.5R Cement', quantity: 4500, unit: 'Quintal', rate: 1750 },
  { component: 'Substructure — 16 mm rebar', materialType: '16mm Deformed Rebar Steel', quantity: 105000, unit: 'Kg', rate: 118 },
  { component: 'Substructure — washed sand', materialType: 'Washed River Sand (Meki/Awash)', quantity: 1800, unit: 'm3', rate: 1450 },
  { component: 'Substructure — 02 aggregate', materialType: 'Crushed Basalt Aggregate 02', quantity: 2200, unit: 'm3', rate: 1650 }
]);

const BOQ_TOTAL = 26505000; // 7,875,000 + 12,390,000 + 2,610,000 + 3,630,000

// Sample interim certificates for the reference project: one paid, one approved and one draft.
// Quantities are measured against the seeded BOQ lines and valued through the real payment
// module, so retention, VAT and withholding match what the payment screen computes.
const DEMO_CERTIFICATES = Object.freeze([
  {
    periodStart: '2026-01-05', periodEnd: '2026-02-28', status: 'paid',
    measurements: [
      { itemNo: '1.1', qty: 320, note: 'Foundation excavation to formation level' },
      { itemNo: '1.2', qty: 1200, note: 'Cement delivered to site' },
      { itemNo: '1.3', qty: 28000, note: 'Rebar delivered and fixed to raft' },
      { itemNo: '1.4', qty: 480, note: 'Washed sand delivered' },
      { itemNo: '1.5', qty: 600, note: 'Aggregate delivered' }
    ]
  },
  {
    periodStart: '2026-03-01', periodEnd: '2026-03-31', status: 'approved',
    measurements: [
      { itemNo: '1.1', qty: 260, note: 'Excavation for lift pit and service trenches' },
      { itemNo: '1.2', qty: 1000, note: 'Cement delivered to site' },
      { itemNo: '1.3', qty: 22000, note: 'Rebar fixed to columns and beams' },
      { itemNo: '2.1', qty: 300, note: 'Ready-mix concrete placed' },
      { itemNo: '2.2', qty: 420, note: 'Formwork erected and struck' }
    ]
  },
  {
    periodStart: '2026-04-01', periodEnd: '2026-04-30', status: 'draft',
    measurements: [
      { itemNo: '2.1', qty: 240, note: 'Ready-mix concrete placed' },
      { itemNo: '2.2', qty: 380, note: 'Formwork erected and struck' },
      { itemNo: '3.1', qty: 350, note: 'Blockwork to first floor' }
    ]
  }
]);

// Measurements for the next period that no certificate has claimed yet, so the measurement
// register has both certified work and work still to be valued.
const DEMO_UNCLAIMED_MEASUREMENTS = Object.freeze({
  periodStart: '2026-05-01',
  periodEnd: '2026-05-31',
  rows: [
    { itemNo: '1.2', qty: 800, note: 'Cement delivered for superstructure' },
    { itemNo: '1.3', qty: 15000, note: 'Rebar delivered for upper floors' },
    { itemNo: '2.1', qty: 360, note: 'Ready-mix concrete placed on level 2' },
    { itemNo: '3.1', qty: 500, note: 'Blockwork to second floor' },
    { itemNo: '3.2', qty: 900, note: 'Cement plaster to internal walls' },
    { itemNo: '4.1', qty: 120, note: 'Drainage pipe laid to rear elevation' },
    { itemNo: '4.2', qty: 1400, note: 'Electrical conduit installed to first floor' }
  ]
});

// Priced BOQ lines for the reference project. They give the payment certificates and the
// document register's linked BOQ / WBS reference real items to point at.
const DEMO_BOQ_ITEMS = Object.freeze([
  { itemNo: '1.1', section: 'Substructure', description: 'Excavation for foundations in ordinary soil', unit: 'm3', contractQty: 1200, rate: 450 },
  { itemNo: '1.2', section: 'Substructure', description: 'Supply of Dangote OPC 42.5R cement', unit: 'Quintal', contractQty: 4500, rate: 1750 },
  { itemNo: '1.3', section: 'Substructure', description: 'Supply and fixing of 16 mm deformed rebar', unit: 'Kg', contractQty: 105000, rate: 118 },
  { itemNo: '1.4', section: 'Substructure', description: 'Supply of washed river sand', unit: 'm3', contractQty: 1800, rate: 1450 },
  { itemNo: '1.5', section: 'Substructure', description: 'Supply of crushed basalt aggregate 02', unit: 'm3', contractQty: 2200, rate: 1650 },
  { itemNo: '2.1', section: 'Superstructure', description: 'C-30 ready-mix concrete to columns, beams and slabs', unit: 'm3', contractQty: 2400, rate: 6800 },
  { itemNo: '2.2', section: 'Superstructure', description: 'Formwork to columns, beams and slabs', unit: 'm2', contractQty: 3200, rate: 850 },
  { itemNo: '3.1', section: 'Finishes', description: '200 mm hollow concrete block wall', unit: 'm2', contractQty: 2800, rate: 620 },
  { itemNo: '3.2', section: 'Finishes', description: 'Cement plaster 15 mm to internal walls', unit: 'm2', contractQty: 6400, rate: 280 },
  { itemNo: '4.1', section: 'MEP', description: 'PVC drainage pipe 110 mm including fittings', unit: 'm', contractQty: 420, rate: 780 },
  { itemNo: '4.2', section: 'MEP', description: 'Electrical conduit and wiring', unit: 'm', contractQty: 5600, rate: 210 }
]);

// KoboToolbox-style supplier quotes. They are written as complete submissions — the same field
// names and choice codes the deployed form uses — and passed through the real webhook parser
// before they are stored, so a fixture that the live intake would refuse fails here instead of
// silently breaking the benchmark. The OPC quotes in Akaki sit at 1,720 / 1,750 / 1,780 ex-VAT,
// giving the 1,750 benchmark the demo's Risk & fraud check is judged against.
const KOBO_QUOTES = Object.freeze([
  {
    minutesAgo: 40,
    submission: {
      _id: 'demo-nefas-001', supplier_name: 'Kality Steel & Cement Trading PLC',
      supplier_phone: '+251911234567', region_zone: 'AA_AKAKI', material_code: 'CEM_OPC_425',
      price_etb: 1750, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.7667, 8.9333]
    }
  },
  {
    minutesAgo: 95,
    submission: {
      _id: 'demo-nefas-002', supplier_name: 'Abbay Building Materials',
      supplier_phone: '+251912345678', region_zone: 'AA_AKAKI', material_code: 'CEM_OPC_425',
      price_etb: 1780, vat_status: 'EXCL_VAT', stock_status: 'LOW_STOCK', _geolocation: [38.7712, 8.9308]
    }
  },
  {
    minutesAgo: 180,
    submission: {
      _id: 'demo-nefas-003', supplier_name: 'Nefas Silk Construction Supply',
      supplier_phone: '+251913456789', region_zone: 'AA_AKAKI', material_code: 'CEM_OPC_425',
      price_etb: 1720, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.7591, 8.9374]
    }
  },
  {
    minutesAgo: 240,
    submission: {
      _id: 'demo-nefas-004', supplier_name: 'Bole Gypsum & Cement',
      supplier_phone: '+251914567890', region_zone: 'AA_BOLE', material_code: 'CEM_OPC_425',
      price_etb: 2020, vat_status: 'INCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.7833, 8.995]
    }
  },
  {
    minutesAgo: 300,
    submission: {
      _id: 'demo-nefas-005', supplier_name: 'Merkato Building Centre',
      supplier_phone: '+251915678901', region_zone: 'AA_MERCATO', material_code: 'CEM_OPC_425',
      price_etb: 1740, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.75, 9.0333]
    }
  },
  {
    minutesAgo: 360,
    submission: {
      _id: 'demo-nefas-006', supplier_name: 'Kaliti Cement Depot',
      supplier_phone: '+251916789012', region_zone: 'AA_AKAKI', material_code: 'CEM_PPC_325',
      price_etb: 1640, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.7629, 8.9271]
    }
  },
  {
    minutesAgo: 420,
    submission: {
      _id: 'demo-nefas-007', supplier_name: 'Akaki Steel House',
      supplier_phone: '+251917890123', region_zone: 'AA_AKAKI', material_code: 'REB_16MM_G60',
      price_etb: 118000, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.774, 8.925]
    }
  },
  {
    minutesAgo: 480,
    submission: {
      _id: 'demo-nefas-008', supplier_name: 'Akaki Steel House',
      supplier_phone: '+251917890123', region_zone: 'AA_AKAKI', material_code: 'REB_12MM_G60',
      price_etb: 114500, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.774, 8.925]
    }
  },
  {
    minutesAgo: 540,
    submission: {
      _id: 'demo-nefas-009', supplier_name: 'Lebu Timber & Plywood',
      supplier_phone: '+251918901234', region_zone: 'AA_AKAKI', material_code: 'PLYWOOD_18MM',
      price_etb: 2450, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.7442, 8.9448]
    }
  },
  {
    minutesAgo: 600,
    submission: {
      _id: 'demo-nefas-010', supplier_name: 'Kality Roofing Supplies',
      supplier_phone: '+251919012345', region_zone: 'AA_AKAKI', material_code: 'EGA_ROOF_28G',
      price_etb: 1850, vat_status: 'EXCL_VAT', stock_status: 'IN_STOCK', _geolocation: [38.7699, 8.9312]
    }
  }
]);
const BUDGET_FORECAST = Object.freeze({ materials: 42500000, labor: 21250000, equipment: 12750000, contingency: 8500000 });
const PHYSICAL_PROGRESS = 18.0;
const BUDGET_SPENT = 15300000; // 18% of 85,000,000

// Controlled documents and formal correspondence for the reference project, so the Document &
// Correspondence Register opens populated. Dates sit inside the first months of the programme.
const DEMO_DOCUMENTS = Object.freeze([
  {
    kind: 'document', discipline: 'architectural', docCode: 'NSL-ARC-DR-001',
    title: 'Architectural General Arrangement — Ground Floor', revision: 'Rev C',
    issueDate: '2026-02-10', authorCompany: 'Lebu Design Studio',
    approvalStatus: 'approved_ifc',
    description: 'Issued for construction ground floor plan, 60 m × 40 m pad, G+6 mixed-use layout.'
  },
  {
    kind: 'document', discipline: 'structural', docCode: 'NSL-STR-DR-004',
    title: 'Foundation and Substructure Reinforcement Details', revision: 'Rev B',
    issueDate: '2026-02-18', authorCompany: 'Abay Structural Engineers',
    approvalStatus: 'approved_ifc',
    description: 'Pad footing, grade beam and column starter bar details for the substructure package.'
  },
  {
    kind: 'document', discipline: 'civil_road', docCode: 'NSL-CIV-DR-002',
    title: 'Site Access and Drainage Layout', revision: 'Rev A',
    issueDate: '2026-03-02', authorCompany: 'Nefas Civil Consultants',
    approvalStatus: 'under_review',
    description: 'Temporary access road, perimeter drain and silt trap arrangement for the site.'
  },
  {
    kind: 'document', discipline: 'mep', docCode: 'NSL-MEP-DR-003',
    title: 'Electrical Single Line Diagram — Main Distribution', revision: 'Rev A',
    issueDate: '2026-03-12', authorCompany: 'Ethio MEP Partners',
    approvalStatus: 'under_review',
    description: 'Main distribution board, feeder schedule and earthing arrangement.'
  },
  {
    kind: 'document', discipline: 'contractual', docCode: 'NSL-CON-DOC-001',
    title: 'Conditions of Contract — Signed Agreement', revision: 'Rev 0',
    issueDate: '2026-01-20', authorCompany: 'Nefas Silk Mixed-Use JV',
    approvalStatus: 'approved_ifc',
    description: 'Signed contract agreement, 85,000,000 ETB, 18-month programme.'
  },
  {
    kind: 'document', discipline: 'architectural', docCode: 'NSL-ARC-DR-001',
    title: 'Architectural General Arrangement — Ground Floor', revision: 'Rev B',
    issueDate: '2026-01-28', authorCompany: 'Lebu Design Studio',
    approvalStatus: 'superseded',
    description: 'Previous issue, replaced by Rev C.'
  },
  {
    kind: 'correspondence', discipline: 'correspondence_rfi', docCode: 'RFI-001',
    title: 'Clarification on pad footing concrete cover', revision: 'Rev 0',
    issueDate: '2026-02-22', authorCompany: 'Nefas Silk Mixed-Use JV',
    correspondenceType: 'rfi', sender: 'Site Engineer — Nefas Silk JV',
    recipient: 'Abay Structural Engineers', dueDate: '2026-02-27',
    responseStatus: 'closed', linkedReference: 'WBS 3.2',
    description: 'Confirm the required concrete cover for pad footings in contact with the ground.'
  },
  {
    kind: 'correspondence', discipline: 'correspondence_rfi', docCode: 'RFI-002',
    title: 'Drainage invert level at site entrance', revision: 'Rev 0',
    issueDate: '2026-03-05', authorCompany: 'Nefas Silk Mixed-Use JV',
    correspondenceType: 'rfi', sender: 'Site Engineer — Nefas Silk JV',
    recipient: 'Nefas Civil Consultants', dueDate: '2026-03-12',
    responseStatus: 'responded', linkedReference: 'BOQ 4.1',
    description: 'Confirm the invert level where the perimeter drain meets the access road.'
  },
  {
    kind: 'correspondence', discipline: 'correspondence_rfi', docCode: 'RFI-003',
    title: 'Main distribution board clearance requirement', revision: 'Rev 0',
    issueDate: '2026-03-15', authorCompany: 'Nefas Silk Mixed-Use JV',
    correspondenceType: 'rfi', sender: 'Site Engineer — Nefas Silk JV',
    recipient: 'Ethio MEP Partners', dueDate: '2026-03-22',
    responseStatus: 'awaiting', linkedReference: 'WBS 6.1',
    description: 'Confirm the minimum working clearance in front of the main distribution board.'
  },
  {
    kind: 'correspondence', discipline: 'correspondence_rfi', docCode: 'SI-001',
    title: 'Site instruction — Protect excavated footing trenches', revision: 'Rev 0',
    issueDate: '2026-02-25', authorCompany: 'Nefas Silk Mixed-Use JV',
    correspondenceType: 'site_instruction', sender: 'Resident Engineer',
    recipient: 'Main Contractor — Nefas Silk JV', dueDate: '2026-03-01',
    responseStatus: 'closed', linkedReference: 'BOQ 1.1',
    description: 'Keep footing trenches dry and cover them before the next rainfall.'
  },
  {
    kind: 'correspondence', discipline: 'correspondence_rfi', docCode: 'SI-002',
    title: 'Site instruction — Temporary access road compaction', revision: 'Rev 0',
    issueDate: '2026-03-08', authorCompany: 'Nefas Silk Mixed-Use JV',
    correspondenceType: 'site_instruction', sender: 'Resident Engineer',
    recipient: 'Main Contractor — Nefas Silk JV', dueDate: '2026-03-14',
    responseStatus: 'responded', linkedReference: 'WBS 8.1',
    description: 'Compact the temporary access road in layers before delivery trucks use it.'
  }
]);

// Tables that hang off a project, in an order the foreign keys accept. Tables an older database
// has not created yet are skipped, exactly as DELETE /api/projects/:id does.
const CHILD_TABLES = Object.freeze([
  'gis_projects',
  'gis_alignment_points',
  'gis_georeferencing',
  'gis_saved_queries',
  'gis_datasets',
  'terrain_surveys',
  'control_point_status_history',
  'surveying_control_points',
  'bim_components',
  'bim_models',
  'model_cache_3d',
  'earthworks_calculations',
  'materials_custom',
  'project_material_rates',
  'bom',
  'budget_forecast',
  'delivery_schedule',
  'project_progress',
  'fraud_detections',
  'deliveries',
  'workers',
  'safety_incidents',
  'activity_logs',
  'project_schedule_tasks',
  'project_documents'
]);

const round2 = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
// Coordinates at a tenth of a millimetre: more precision than a survey observation, and it keeps
// the footprint ring tidy to read.
const round7 = value => Math.round(Number(value) * 1e7) / 1e7;

async function wipeChildRecords(client, projectId) {
  for (const table of CHILD_TABLES) {
    try {
      await client.query(`DELETE FROM ${table} WHERE project_id = $1`, [projectId]);
    } catch (err) {
      if (err.code !== '42P01') throw err; // undefined_table: feature not in this database yet
    }
  }
}

/**
 * The pad, in EPSG:4326, exactly as the survey sets the building out.
 *
 * Model metres are carried into latitude and longitude by the three verified benchmarks, so this
 * is the rectangle the control network fixes — not a second, hand-typed footprint that can fall
 * out of step with the coordinates next to it.
 */
function surveyedFootprint() {
  const pairFor = (name) => ALIGNMENT.find((entry) => entry.name === name);
  const pointFor = (name) => CONTROL_POINTS.find((entry) => entry.name === name);

  const origin = pointFor('NSL-BM-01');
  const eastPoint = pointFor('NSL-BM-02');
  const northPoint = pointFor('NSL-BM-03');
  const eastPair = pairFor('NSL-BM-02');
  const northPair = pairFor('NSL-BM-03');

  if (!origin || !eastPoint || !northPoint || !eastPair || !northPair) {
    throw new Error('The alignment network no longer names NSL-BM-01/02/03, so the footprint has no frame.');
  }

  // One metre east and one metre north, in degrees, from the benchmarks themselves.
  const perMetreEast = [
    (eastPoint.longitude - origin.longitude) / eastPair.modelEast,
    (eastPoint.latitude - origin.latitude) / eastPair.modelEast
  ];
  const perMetreNorth = [
    (northPoint.longitude - origin.longitude) / northPair.modelNorth,
    (northPoint.latitude - origin.latitude) / northPair.modelNorth
  ];

  const at = (eastM, northM) => [
    round7(origin.longitude + eastM * perMetreEast[0] + northM * perMetreNorth[0]),
    round7(origin.latitude + eastM * perMetreEast[1] + northM * perMetreNorth[1])
  ];

  const ring = [
    [0, 0],
    [BUILDING.widthM, 0],
    [BUILDING.widthM, BUILDING.depthM],
    [0, BUILDING.depthM],
    [0, 0]
  ].map(([eastM, northM]) => at(eastM, northM));

  return { type: 'Polygon', coordinates: [ring] };
}

/** One box as glTF triangles: [x, y, z] corners wound per face, each face carrying its normal. */
function boxTriangles(east0, east1, north0, north1, bottom, top) {
  // glTF is Y-up and the model's own axes run east and north, so z is -north.
  const corner = (east, north, height) => [east, height, -north];
  const e0n0b = corner(east0, north0, bottom);
  const e1n0b = corner(east1, north0, bottom);
  const e1n1b = corner(east1, north1, bottom);
  const e0n1b = corner(east0, north1, bottom);
  const e0n0t = corner(east0, north0, top);
  const e1n0t = corner(east1, north0, top);
  const e1n1t = corner(east1, north1, top);
  const e0n1t = corner(east0, north1, top);

  const faces = [
    [[e0n0b, e1n0b, e1n0t, e0n0t], [0, 0, -1]],
    [[e1n1b, e0n1b, e0n1t, e1n1t], [0, 0, 1]],
    [[e0n1b, e0n0b, e0n0t, e0n1t], [-1, 0, 0]],
    [[e1n0b, e1n1b, e1n1t, e1n0t], [1, 0, 0]],
    [[e0n0t, e1n0t, e1n1t, e0n1t], [0, 1, 0]],
    [[e0n1b, e1n1b, e1n0b, e0n0b], [0, -1, 0]]
  ];

  const triangles = [];
  for (const [quad, normal] of faces) {
    triangles.push([quad[0], quad[1], quad[2], normal], [quad[0], quad[2], quad[3], normal]);
  }
  return triangles;
}

/**
 * The demo building as a glTF the twin, the 3D viewer and the map layer can all draw.
 *
 * Four walls, a ground slab and a roof: enough to read as the building the programme describes,
 * small enough to keep a rehearsal fast, and generated from BUILDING so the height is the storey
 * count times the storey height instead of a number typed a second time.
 */
function demoBuildingGltf() {
  const thickness = BUILDING.wallThicknessM;
  const slab = Math.min(thickness, 0.5);
  const width = BUILDING.widthM;
  const depth = BUILDING.depthM;
  const storeyHeight = BUILDING.typicalStoreyHeightM;

  // One mesh per storey, not one mesh for the tower: the twin colours what it is given per
  // level, so a single block could only ever be tinted as the ground floor.
  const levels = planStoreyRows({ totalStoreys: BUILDING.totalStoreys, heightM: storeyHeight });
  const parts = levels.map((level) => {
    const base = level.elevationM;
    const top = round7(base + storeyHeight);
    const triangles = [
      ...boxTriangles(0, width, 0, thickness, base, top), // south wall
      ...boxTriangles(0, width, depth - thickness, depth, base, top), // north wall
      ...boxTriangles(0, thickness, thickness, depth - thickness, base, top), // west wall
      ...boxTriangles(width - thickness, width, thickness, depth - thickness, base, top), // east wall
      ...boxTriangles(0, width, 0, depth, base, round7(base + slab)) // this floor's slab
    ];
    if (level.index === levels.length - 1) {
      triangles.push(...boxTriangles(0, width, 0, depth, round7(top - slab), top)); // roof
    }
    const positions = [];
    const normals = [];
    for (const [a, b, c, normal] of triangles) {
      positions.push(...a, ...b, ...c);
      for (let vertex = 0; vertex < 3; vertex += 1) normals.push(...normal);
    }
    return { name: level.name, positions, normals };
  });

  const binaryParts = [];
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  let offset = 0;

  for (const part of parts) {
    const positionBytes = Buffer.from(new Float32Array(part.positions).buffer);
    const normalBytes = Buffer.from(new Float32Array(part.normals).buffer);
    binaryParts.push(positionBytes, normalBytes);

    const xs = part.positions.filter((_, index) => index % 3 === 0);
    const ys = part.positions.filter((_, index) => index % 3 === 1);
    const zs = part.positions.filter((_, index) => index % 3 === 2);

    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: positionBytes.length, target: 34962 });
    offset += positionBytes.length;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: normalBytes.length, target: 34962 });
    offset += normalBytes.length;

    accessors.push({
      bufferView: bufferViews.length - 2,
      componentType: 5126,
      count: part.positions.length / 3,
      type: 'VEC3',
      min: [Math.min(...xs), Math.min(...ys), Math.min(...zs)],
      max: [Math.max(...xs), Math.max(...ys), Math.max(...zs)]
    });
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType: 5126,
      count: part.normals.length / 3,
      type: 'VEC3'
    });

    meshes.push({
      name: part.name,
      primitives: [{
        attributes: { POSITION: accessors.length - 2, NORMAL: accessors.length - 1 },
        material: 0
      }]
    });
  }

  const binary = Buffer.concat(binaryParts);
  // One node per level under one building node: the scene reads as G, G+1 … like the twin does.
  const levelNodes = parts.map((part, index) => ({ mesh: index, name: part.name }));
  const buildingNode = { name: DEMO_PROJECT.name, children: levelNodes.map((_, index) => index) };

  const gltf = {
    asset: { version: '2.0', generator: 'SiteTrackerPro demo project' },
    scene: 0,
    scenes: [{ nodes: [levelNodes.length] }],
    nodes: [...levelNodes, buildingNode],
    meshes,
    materials: [{
      name: 'Concrete',
      doubleSided: true,
      pbrMetallicRoughness: {
        baseColorFactor: [0.82, 0.78, 0.7, 1],
        metallicFactor: 0,
        roughnessFactor: 0.8
      }
    }],
    buffers: [{
      byteLength: binary.length,
      uri: 'data:application/octet-stream;base64,' + binary.toString('base64')
    }],
    bufferViews,
    accessors
  };

  return Buffer.from(JSON.stringify(gltf), 'utf8');
}

/**
 * Writes the whole reference project inside one transaction.
 *
 * @param {object} options
 * @param {import('pg').Pool} options.pool
 * @param {number} options.userId       the signed-in account that will own the project
 * @param {object} [options.actor]      snapshot fields for the audit trail
 * @param {object} [options.audit]      the audit module (backend/audit.js); optional
 */
async function seedNefasSilkDemo({ pool, userId, actor = {}, audit = null, storage = null }) {
  if (!Number.isInteger(Number(userId)) || Number(userId) <= 0) {
    throw new TypeError('A valid user id is required to own the demo project.');
  }

  const ownerId = Number(userId);
  const client = await pool.connect();
  // The pad the survey sets out, used for the project row and the twin both.
  const footprint = surveyedFootprint();

  try {
    await client.query('BEGIN');

    const existing = await client.query(
      'SELECT id FROM projects WHERE user_id = $1 AND name = $2 ORDER BY id DESC LIMIT 1',
      [ownerId, DEMO_PROJECT.name]
    );
    const reused = existing.rows.length > 0;
    let project;

    if (reused) {
      const projectId = existing.rows[0].id;
      await wipeChildRecords(client, projectId);
      project = (await client.query(
        `UPDATE projects
            SET description = $1, budget = $2, location = $3, timeline = $4,
                footprint_geojson = $5, total_storeys = $6, typical_storey_height_m = $7,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = $8 AND user_id = $9
          RETURNING *`,
        [
          DEMO_PROJECT.description,
          DEMO_PROJECT.budget,
          DEMO_PROJECT.location,
          DEMO_PROJECT.timeline,
          footprint,
          BUILDING.totalStoreys,
          BUILDING.typicalStoreyHeightM,
          projectId,
          ownerId
        ]
      )).rows[0];
    } else {
      project = (await client.query(
        `INSERT INTO projects
           (user_id, name, description, budget, location, timeline,
            footprint_geojson, total_storeys, typical_storey_height_m)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          ownerId,
          DEMO_PROJECT.name,
          DEMO_PROJECT.description,
          DEMO_PROJECT.budget,
          DEMO_PROJECT.location,
          DEMO_PROJECT.timeline,
          footprint,
          BUILDING.totalStoreys,
          BUILDING.typicalStoreyHeightM
        ]
      )).rows[0];
    }

    // ---- Stage 2: survey control network, verified -------------------------
    const controlPoints = [];
    for (const point of CONTROL_POINTS) {
      const inserted = await client.query(
        `INSERT INTO surveying_control_points
           (project_id, name, latitude, longitude, benchmark_elevation, ground_level, floor_level,
            foundation_depth, building_footprint, is_benchmark, vertical_datum, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'verified')
         RETURNING *`,
        [
          project.id,
          point.name,
          point.latitude,
          point.longitude,
          point.benchmarkElevation,
          point.groundLevel ?? null,
          point.floorLevel ?? null,
          point.foundationDepth ?? null,
          point.buildingFootprint ?? null,
          point.isBenchmark === true,
          VERTICAL_DATUM
        ]
      );
      const row = inserted.rows[0];
      controlPoints.push(row);

      await client.query(
        `INSERT INTO control_point_status_history
           (control_point_id, project_id, from_status, to_status, changed_by, changed_by_name, changed_by_email, source)
         VALUES ($1, $2, NULL, 'submitted', $3, $4, $5, 'created')`,
        [row.id, project.id, actor.id ?? ownerId, actor.name ?? null, actor.email ?? null]
      );
      await client.query(
        `INSERT INTO control_point_status_history
           (control_point_id, project_id, from_status, to_status, changed_by, changed_by_name, changed_by_email, source, note)
         VALUES ($1, $2, 'submitted', 'verified', $3, $4, $5, 'status', $6)`,
        [
          row.id,
          project.id,
          actor.id ?? ownerId,
          actor.name ?? null,
          actor.email ?? null,
          'Verified against the Nefas Silk control network.'
        ]
      );
    }

    // ---- Stage 2 (continued): the analytical earthworks balance -----------
    // Ground 2350 m, finished floor 2351 m: 1 m of fill over the pad, plus the 2.5 m
    // foundation excavation over the same 2,400 m² footprint.
    const volumes = calculateEarthworksVolumes({
      buildingFootprint: 2400,
      foundationDepth: 2.5,
      fillDepth: 1
    });
    const earthworks = (await client.query(
      `INSERT INTO earthworks_calculations (project_id, cut_volume, fill_volume, net_volume)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [project.id, volumes.cutVolume, volumes.fillVolume, volumes.netVolume]
    )).rows[0];

    // ---- Stage 3: GIS workspace, footprint polygon, georeferencing ---------
    const workspace = (await client.query(
      `INSERT INTO gis_projects (project_id, name, description, working_crs, vertical_datum, view_state, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        project.id,
        'Nefas Silk G+6 Workspace',
        'Saved map view for the Nefas Silk pad: survey control, site footprint and the project DEM.',
        DEMO_PROJECT.crs,
        VERTICAL_DATUM,
        JSON.stringify({ center: [38.7324, 8.9485], zoom: 18 }),
        ownerId
      ]
    )).rows[0];

    const dataset = (await client.query(
      `INSERT INTO gis_datasets
         (project_id, name, source, source_query, licence, attribution, crs, geometry_type,
          feature_count, bbox, geojson, processing_history)
       VALUES ($1,$2,$3,$4,$5,$6,'EPSG:4326','Polygon',$7,$8,$9,$10)
       RETURNING *`,
      [
        project.id,
        'Nefas Silk G+6 Pad',
        'Survey control network',
        JSON.stringify({ control_points: CONTROL_POINTS.map(point => point.name) }),
        'Project data',
        'SiteTrackerPro demo fixture',
        SITE_POLYGON.features.length,
        JSON.stringify([38.7324, 8.9485, 38.732945, 8.948862]),
        JSON.stringify(SITE_POLYGON),
        JSON.stringify([
          {
            at: new Date().toISOString(),
            action: 'import',
            source: 'Survey control network',
            featureCount: SITE_POLYGON.features.length,
            note: '60 m × 40 m building pad derived from NSL-BM-01/02/03 (EPSG:4326).'
          }
        ])
      ]
    )).rows[0];

    await client.query(
      `INSERT INTO gis_layers (gis_project_id, name, kind, dataset_id, source_ref, style, opacity, visible, z_index)
       VALUES ($1, $2, 'dataset', $3, $4, $5, 1, TRUE, 1)`,
      [
        workspace.id,
        'Nefas Silk G+6 Pad',
        dataset.id,
        JSON.stringify({ crs: 'EPSG:4326' }),
        JSON.stringify({ color: '#39d98a', weight: 2, fillOpacity: 0.18 })
      ]
    );

    const pointByName = new Map(controlPoints.map(point => [point.name, point]));
    for (const pair of ALIGNMENT) {
      const point = pointByName.get(pair.name);
      await client.query(
        `INSERT INTO gis_alignment_points (project_id, control_point_id, model_east, model_north, model_up)
         VALUES ($1, $2, $3, $4, $5)`,
        [project.id, point.id, pair.modelEast, pair.modelNorth, pair.modelUp]
      );
    }

    const georeferencing = (await client.query(
      `INSERT INTO gis_georeferencing
         (project_id, crs, vertical_datum, anchor_lat, anchor_lon, anchor_elevation,
          model_origin_east, model_origin_north, model_origin_up, rotation_deg, scale, z_offset,
          notes, verified_by, north_reference, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'grid',CURRENT_TIMESTAMP)
       ON CONFLICT (project_id) DO UPDATE SET
         crs = EXCLUDED.crs, vertical_datum = EXCLUDED.vertical_datum,
         anchor_lat = EXCLUDED.anchor_lat, anchor_lon = EXCLUDED.anchor_lon,
         anchor_elevation = EXCLUDED.anchor_elevation,
         model_origin_east = EXCLUDED.model_origin_east, model_origin_north = EXCLUDED.model_origin_north,
         model_origin_up = EXCLUDED.model_origin_up, rotation_deg = EXCLUDED.rotation_deg,
         scale = EXCLUDED.scale, z_offset = EXCLUDED.z_offset, notes = EXCLUDED.notes,
         verified_by = EXCLUDED.verified_by, north_reference = EXCLUDED.north_reference,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [
        project.id,
        DEMO_PROJECT.crs,
        VERTICAL_DATUM,
        CONTROL_POINTS[0].latitude,
        CONTROL_POINTS[0].longitude,
        CONTROL_POINTS[0].benchmarkElevation,
        0,
        0,
        0,
        0,
        1,
        0,
        'Local model metres anchored at NSL-BM-01; alignment pairs resolve at 0.00 m residual.',
        actor.name || actor.email || null
      ]
    )).rows[0];

    // ---- Stage 3 (continued): the levels and the model the twin draws -----
    // One level per storey the programme lists, named and levelled by the same helper the twin
    // uses, so the stage never has to invent storeys. Status follows the recorded progress:
    // substructure 18% means the ground floor is the one in hand, not a finished building.
    const storeyPlan = planStoreyRows({
      totalStoreys: BUILDING.totalStoreys,
      heightM: BUILDING.typicalStoreyHeightM
    });
    const storeys = [];
    for (const plan of storeyPlan) {
      const inProgress = plan.index === 0;
      const saved = await client.query(
        `INSERT INTO project_storeys
           (project_id, storey_index, storey_name, elevation_m, completion_pct, status)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (project_id, storey_index) DO UPDATE
            SET storey_name = EXCLUDED.storey_name, elevation_m = EXCLUDED.elevation_m,
                completion_pct = EXCLUDED.completion_pct, status = EXCLUDED.status,
                updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [
          project.id,
          plan.index,
          plan.name,
          plan.elevationM,
          inProgress ? PHYSICAL_PROGRESS : 0,
          inProgress ? 'in_progress' : 'not_started'
        ]
      );
      storeys.push(saved.rows[0]);
    }

    // The linked building. The key is fixed rather than random so a rehearsal overwrites the
    // same object instead of leaving a model behind on every run.
    let buildingModel = null;
    if (storage && typeof storage.writeBuffer === 'function') {
      const modelKey = `projects/${project.id}/models/demo-${BUILDING.fileName}`;
      await storage.writeBuffer(demoBuildingGltf(), modelKey, { contentType: BUILDING.fileType });
      buildingModel = (await client.query(
        `INSERT INTO bim_models (project_id, file_name, file_path, file_type)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [project.id, BUILDING.fileName, modelKey, BUILDING.fileType]
      )).rows[0];
    }

    // ---- Stage 4: take-off, rates, budget, progress -----------------------
    for (const item of TAKEOFF) {
      await client.query(
        `INSERT INTO bim_components (project_id, component_name, material_type, quantity, unit, phase)
         VALUES ($1, $2, $3, $4, $5, 'Substructure')`,
        [project.id, item.component, item.materialType, item.quantity, item.unit]
      );
      await client.query(
        `INSERT INTO project_material_rates (project_id, material_type, unit, rate, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (project_id, material_type, unit) DO UPDATE SET rate = EXCLUDED.rate, updated_at = NOW()`,
        [project.id, item.materialType, item.unit, item.rate]
      );
    }

    const bom = (await client.query(
      `INSERT INTO bom (project_id, components, total_cost) VALUES ($1, $2, $3) RETURNING *`,
      [
        project.id,
        JSON.stringify(TAKEOFF.map(item => ({
          material: item.materialType,
          quantity: item.quantity,
          unit: item.unit,
          rate: item.rate,
          amount: round2(item.quantity * item.rate)
        }))),
        BOQ_TOTAL
      ]
    )).rows[0];

    const forecast = (await client.query(
      `INSERT INTO budget_forecast (project_id, materials, labor, equipment, contingency)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [project.id, BUDGET_FORECAST.materials, BUDGET_FORECAST.labor, BUDGET_FORECAST.equipment, BUDGET_FORECAST.contingency]
    )).rows[0];

    const progress = (await client.query(
      `INSERT INTO project_progress (project_id, progress_percent, budget_spent, notes)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [
        project.id,
        PHYSICAL_PROGRESS,
        BUDGET_SPENT,
        'Substructure 18% complete: excavation, blinding and the first lift of foundation concrete.'
      ]
    )).rows[0];

    // ---- Stage 4 (continued): payment assurance ---------------------------
    // Two checks, using the columns the Risk & fraud screen already reads: one clean delivery
    // at the market price, and one inflated cement claim that must be blocked.
    const marketPrice = 1750;
    const releasedPrice = 1760;
    const releasedVariance = (releasedPrice - marketPrice) / marketPrice; // +0.57%, inside the 5% tolerance
    const invoicedPrice = 2480;
    const priceVariance = (invoicedPrice - marketPrice) / marketPrice; // +41.7%
    const quantityVariance = 0;
    const timingWeeks = 3.5;

    await client.query(
      `INSERT INTO fraud_detections (project_id, fraud_score, recommendation, details)
       VALUES ($1, $2, 'APPROVE', $3)`,
      [
        project.id,
        0,
        JSON.stringify({
          qtyVariance: 0,
          priceVariance: releasedVariance,
          datesDiff: 0,
          excessClaimed: 0,
          totalPoints: 0,
          threshold: 70,
          factors: [
            { key: 'price', label: 'Price against market', measured: 0.6, unit: '%', tolerance: 5, saturation: 20, maxPoints: 75, points: 0, withinTolerance: true, explanation: 'Invoiced 1,760 ETB against the 1,750 ETB benchmark — 0.6% above, inside the 5% tolerance.' },
            { key: 'quantity', label: 'Quantity against take-off', measured: 0, unit: '%', tolerance: 5, saturation: 25, maxPoints: 20, points: 0, withinTolerance: true, explanation: 'Delivered quantity matches the approved take-off.' },
            { key: 'timing', label: 'Delivery against schedule', measured: 0, unit: 'weeks', tolerance: 1, saturation: 5, maxPoints: 8, points: 0, withinTolerance: true, explanation: 'Delivered on the scheduled date, inside the 1-week tolerance.' }
          ],
          invoice: {
            supplier: 'Kality Steel & Cement Trading PLC',
            material: 'Dangote OPC 42.5R Cement',
            quantity: 600,
            unit: 'Quintal',
            unitPrice: releasedPrice,
            benchmarkPrice: marketPrice
          }
        })
      ]
    );

    const blocked = (await client.query(
      `INSERT INTO fraud_detections (project_id, fraud_score, recommendation, details)
       VALUES ($1, $2, 'BLOCK_PAYMENT', $3)
       RETURNING *`,
      [
        project.id,
        80.0,
        JSON.stringify({
          qtyVariance: quantityVariance,
          priceVariance,
          datesDiff: timingWeeks,
          excessClaimed: round2(500 * (invoicedPrice - marketPrice)),
          totalPoints: 80,
          threshold: 70,
          factors: [
            { key: 'price', label: 'Price against market', measured: 41.7, unit: '%', tolerance: 5, saturation: 20, maxPoints: 75, points: 75, withinTolerance: false, explanation: '500 Quintals invoiced at 2,480 ETB against a 1,750 ETB Addis Ababa benchmark — 41.7% above, past the 20% saturation point, so the full 75 points.' },
            { key: 'quantity', label: 'Quantity against take-off', measured: 0, unit: '%', tolerance: 5, saturation: 25, maxPoints: 20, points: 0, withinTolerance: true, explanation: 'Quantity matches the approved take-off; the price does not.' },
            { key: 'timing', label: 'Delivery against schedule', measured: 3.5, unit: 'weeks', tolerance: 1, saturation: 5, maxPoints: 8, points: 5, withinTolerance: false, explanation: 'Invoice dated three and a half weeks after the recorded delivery — 2.5 weeks beyond the 1-week tolerance, scoring 5 of 8 points.' }
          ],
          invoice: {
            supplier: 'Selam Building Materials Supply',
            material: 'Dangote OPC 42.5R Cement',
            quantity: 500,
            unit: 'Quintal',
            unitPrice: invoicedPrice,
            benchmarkPrice: marketPrice
          }
        })
      ]
    )).rows[0];

    // ---- Stage 4 (continued): the project history the screens read ---------
    const activity = [
      ['project.created', 'Project created: NEFAS SILK MIXED-USE G+6 · 85,000,000 ETB · 18 months.'],
      ['survey.verified', 'Control network NSL-BM-01/02/03 verified; 60 m × 40 m pad staked.'],
      ['earthworks.saved', `Earthworks balance saved: cut ${volumes.cutVolume} m³, fill ${volumes.fillVolume} m³.`],
      ['gis.workspace', 'GIS workspace saved with the site footprint and 3-point georeferencing alignment.'],
      ['boq.baseline', 'Baseline take-off and rates saved for the four substructure materials.'],
      ['assurance.blocked', 'Cement invoice blocked at 80.0% risk: 41.7% above the market benchmark.'],
      ['market.kobo_ingest', `${KOBO_QUOTES.length} KoboToolbox supplier quotes stored for the Akaki, Bole and Mercato market zones.`]
    ];
    for (const [action, details] of activity) {
      await client.query(
        `INSERT INTO activity_logs (project_id, user_id, action, details) VALUES ($1, $2, $3, $4)`,
        [project.id, ownerId, action, details]
      );
    }

    // ---- Market feed: KoboToolbox-style supplier quotes --------------------
    // Stored through the same parser and upsert the webhook uses, so the feed, the 14-day
    // benchmark and Risk & fraud's auto-fill all read rows shaped exactly like field arrivals.
    const nowMs = Date.now();
    const marketRows = KOBO_QUOTES.map(quote => {
      const parsed = market.parseKoboSubmission({
        ...quote.submission,
        _submission_time: new Date(nowMs - quote.minutesAgo * 60000).toISOString()
      });
      if (!parsed.ok) {
        throw new Error(`Demo quote ${quote.submission._id} would be refused by the webhook: ${parsed.error}`);
      }
      return parsed.row;
    });
    let marketStored = { inserted: 0, ids: [] };
    try {
      await client.query("DELETE FROM supplier_daily_prices WHERE kobo_submission_id LIKE 'demo-nefas-%'");
      marketStored = await market.upsertSupplierPrices(client, marketRows);
    } catch (err) {
      // A database restored from a very old backup may not have the market tables yet; the
      // rest of the demo still loads and the feed simply stays empty.
      if (err.code !== '42P01') throw err;
      marketStored = { inserted: 0, ids: [] };
    }

    // The programme the site is measured against, so the Gantt is populated the moment the
    // reference project loads instead of showing an empty chart on stage.
    let scheduleSeeded = 0;
    try {
      const placeholders = [];
      const values = [];
      NEFAS_SILK_SCHEDULE.forEach((task, index) => {
        const base = index * 12;
        values.push(
          project.id, task.wbs, task.name, task.level, task.summary, task.milestone,
          task.start, task.finish, task.days, task.percent, task.predecessors, index + 1
        );
        placeholders.push('(' + Array.from({ length: 12 }, (_, offset) => '$' + (base + offset + 1)).join(', ') + ')');
      });

      await client.query(
        `INSERT INTO project_schedule_tasks
           (project_id, wbs, name, outline_level, is_summary, is_milestone,
            start_date, finish_date, duration_days, percent_complete, predecessors, task_id)
         VALUES ${placeholders.join(', ')}`,
        values
      );
      scheduleSeeded = NEFAS_SILK_SCHEDULE.length;
    } catch (err) {
      // A database that has not run ensureSchema() since the schedule shipped still loads the
      // rest of the demo; the Gantt then offers its import instead.
      if (err.code !== '42P01') throw err;
    }

    // Priced BOQ lines, so payment certificates and the document register's linked BOQ / WBS
    // reference have real items. Certificates are cleared first because their lines block a
    // BOQ delete with RESTRICT; deleting them also cascades their lines and payments.
    let boqSeeded = 0;
    try {
      const hasCertificates = await client.query("SELECT to_regclass('public.payment_certificates') AS name");
      if (hasCertificates.rows[0].name) {
        await client.query('DELETE FROM payment_certificates WHERE project_id = $1', [project.id]);
      }
      await client.query('DELETE FROM boq_items WHERE project_id = $1', [project.id]);
      for (const item of DEMO_BOQ_ITEMS) {
        await client.query(
          `INSERT INTO boq_items
             (project_id, item_no, section, description, unit, contract_qty, rate)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [project.id, item.itemNo, item.section, item.description, item.unit, item.contractQty, item.rate]
        );
        boqSeeded += 1;
      }
    } catch (err) {
      // A database that has not run ensureSchema() since the BOQ shipped still loads the rest.
      if (err.code !== '42P01') throw err;
    }

    // Controlled documents and correspondence, so the register opens populated. A database
    // that has not run ensureSchema() since the register shipped still loads the rest.
    let documentsSeeded = 0;
    try {
      for (const doc of DEMO_DOCUMENTS) {
        await client.query(
          `INSERT INTO project_documents
             (project_id, kind, discipline, doc_code, title, revision, issue_date, author_company,
              approval_status, description, correspondence_type, sender, recipient, due_date,
              response_status, linked_reference, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
          [
            project.id, doc.kind, doc.discipline, doc.docCode, doc.title, doc.revision || 'Rev 0',
            doc.issueDate, doc.authorCompany || null,
            doc.kind === 'correspondence' ? 'draft' : doc.approvalStatus,
            doc.description || null, doc.correspondenceType || null,
            doc.sender || null, doc.recipient || null, doc.dueDate || null,
            doc.responseStatus || null, doc.linkedReference || null, ownerId
          ]
        );
        documentsSeeded += 1;
      }
    } catch (err) {
      if (err.code !== '42P01') throw err;
    }

    await client.query('COMMIT');

    // Payment certificates, valued through the real payment module so the arithmetic matches
    // the payment screen. This runs after the main transaction because the module opens its
    // own transactions on the pool.
    const certificatesSeeded = [];
    let unclaimedSeeded = 0;
    try {
      const boqRows = await pool.query('SELECT id, item_no FROM boq_items WHERE project_id = $1', [project.id]);
      const itemIdByNo = new Map(boqRows.rows.map(row => [row.item_no, row.id]));
      await paymentCertificates.saveTerms(pool, project.id, { updatedBy: ownerId });
      for (const spec of DEMO_CERTIFICATES) {
        for (const measurement of spec.measurements) {
          const boqItemId = itemIdByNo.get(measurement.itemNo);
          if (!boqItemId) continue;
          await paymentCertificates.createMeasurement({
            db: pool,
            projectId: project.id,
            body: {
              boqItemId,
              periodStart: spec.periodStart,
              periodEnd: spec.periodEnd,
              qty: measurement.qty,
              note: measurement.note,
              source: 'manual'
            },
            userId: ownerId
          });
        }
        const created = await paymentCertificates.createCertificate({
          db: pool,
          projectId: project.id,
          periodStart: spec.periodStart,
          periodEnd: spec.periodEnd,
          userId: ownerId
        });
        const certificateId = created.certificate.id;
        const steps = spec.status === 'paid'
          ? ['submit', 'approve', 'pay']
          : spec.status === 'approved'
            ? ['submit', 'approve']
            : [];
        if (spec.status === 'draft') {
          // Sample certificate 3 stays in draft so the review flow can be demonstrated.
          await pool.query(
            `UPDATE payment_certificates
                SET status = 'draft', submitted_at = NULL, locked_at = NULL
              WHERE id = $1 AND project_id = $2`,
            [certificateId, project.id]
          );
        } else {
          for (const step of steps) {
            await paymentCertificates.moveCertificate({
              db: pool, projectId: project.id, certificateId, step, userId: ownerId
            });
          }
        }
        certificatesSeeded.push({ certificateNo: created.certificate.certificateNo, status: spec.status });
      }

      // Leave the next period's measurements unclaimed, so the measurement register shows work
      // waiting to be certified as well as work already on a certificate.
      for (const row of DEMO_UNCLAIMED_MEASUREMENTS.rows) {
        const boqItemId = itemIdByNo.get(row.itemNo);
        if (!boqItemId) continue;
        await paymentCertificates.createMeasurement({
          db: pool,
          projectId: project.id,
          body: {
            boqItemId,
            periodStart: DEMO_UNCLAIMED_MEASUREMENTS.periodStart,
            periodEnd: DEMO_UNCLAIMED_MEASUREMENTS.periodEnd,
            qty: row.qty,
            note: row.note,
            source: 'manual'
          },
          userId: ownerId
        });
        unclaimedSeeded += 1;
      }
    } catch (err) {
      // A database that has not run ensureSchema() since payment certificates shipped still
      // loads the rest of the demo.
      if (err.code !== '42P01') throw err;
    }

    if (audit && typeof audit.record === 'function') {
      await audit.record(pool, {
        actorId: ownerId,
        actorEmail: actor.email || null,
        actorName: actor.name || null,
        actorRole: 'admin',
        action: 'demo.seed',
        targetType: 'project',
        targetId: project.id,
        projectId: project.id,
        summary: `${reused ? 'Reset' : 'Created'} the Nefas Silk reference project`,
        detail: { name: DEMO_PROJECT.name, reused, controlPoints: CONTROL_POINTS.length, earthworks: volumes, blockedPayment: blocked.id }
      });
    }

    return {
      reused,
      project,
      controlPoints,
      earthworks,
      workspace,
      dataset,
      georeferencing,
      footprint,
      storeys: storeys.length,
      model: buildingModel,
      alignmentPairs: ALIGNMENT.length,
      bom,
      budgetForecast: forecast,
      progress,
      blockedPayment: blocked,
      schedule: { tasks: scheduleSeeded },
      boq: { items: boqSeeded },
      certificates: { count: certificatesSeeded.length, entries: certificatesSeeded },
      measurements: {
        total: DEMO_CERTIFICATES.reduce((sum, cert) => sum + cert.measurements.length, 0) + unclaimedSeeded,
        unclaimed: unclaimedSeeded
      },
      documents: {
        total: documentsSeeded,
        controlled: DEMO_DOCUMENTS.filter(doc => doc.kind === 'document').length,
        correspondence: DEMO_DOCUMENTS.filter(doc => doc.kind === 'correspondence').length
      },
      koboQuotes: {
        stored: marketStored.ids.length,
        zones: [...new Set(marketRows.map(row => row.regionZone))],
        materials: [...new Set(marketRows.map(row => row.materialCode))]
      },
      takeoff: TAKEOFF.map(item => ({ ...item, amount: round2(item.quantity * item.rate) })),
      totals: {
        budget: DEMO_PROJECT.budget,
        boq: BOQ_TOTAL,
        budgetSpent: BUDGET_SPENT,
        physicalProgress: PHYSICAL_PROGRESS,
        cutVolume: volumes.cutVolume,
        fillVolume: volumes.fillVolume,
        netVolume: volumes.netVolume
      }
    };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* the original error wins */ }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * What the guided tour shows for a project. Every number is read from the tables the
 * application already writes, so a step can only be complete because the data exists.
 */
async function tourStatus({ db, projectId }) {
  const id = Number(projectId);
  const safe = async (sql, params = [id]) => {
    try {
      const result = await db.query(sql, params);
      return result.rows;
    } catch (err) {
      if (err.code === '42P01') return [];
      throw err;
    }
  };

  const project = (await safe('SELECT id, name, budget, location, timeline, created_at FROM projects WHERE id = $1', [id]))[0] || null;
  if (!project) return null;

  const [controlPoints, terrain, workspaces, datasets, earthworks, georeferencing, alignment, takeoff, bomRows, progressRows, fraud, auditEvents, scheduleRows] = await Promise.all([
    safe('SELECT id, name, status FROM surveying_control_points WHERE project_id = $1'),
    safe('SELECT id, status FROM terrain_surveys WHERE project_id = $1'),
    safe('SELECT id, name FROM gis_projects WHERE project_id = $1'),
    safe('SELECT id, name FROM gis_datasets WHERE project_id = $1'),
    safe('SELECT id FROM earthworks_calculations WHERE project_id = $1'),
    safe('SELECT project_id FROM gis_georeferencing WHERE project_id = $1'),
    safe('SELECT id FROM gis_alignment_points WHERE project_id = $1'),
    safe('SELECT id FROM bim_components WHERE project_id = $1'),
    safe('SELECT id FROM bom WHERE project_id = $1'),
    safe('SELECT id, progress_percent FROM project_progress WHERE project_id = $1'),
    safe('SELECT id, fraud_score, recommendation FROM fraud_detections WHERE project_id = $1'),
    safe('SELECT id FROM audit_events WHERE project_id = $1'),
    safe('SELECT id FROM project_schedule_tasks WHERE project_id = $1')
  ]);

  const verifiedBenchmarks = controlPoints.filter(point => String(point.status).toLowerCase() === 'verified').length;
  const terrainReady = terrain.filter(survey => survey.status === 'ready').length;
  const blockedPayments = fraud.filter(alert => String(alert.recommendation).toUpperCase() === 'BLOCK_PAYMENT').length;
  const latestProgress = progressRows.length
    ? Math.max(...progressRows.map(row => Number(row.progress_percent) || 0))
    : 0;

  const steps = [
    {
      id: 'project',
      title: 'Create project',
      hint: 'Name, location, budget and timeline. The rest of the workspace follows this record.',
      done: Boolean(project),
      screen: 'project-details',
      evidence: project.location || 'No location recorded'
    },
    {
      id: 'survey',
      title: 'Verify survey benchmarks',
      hint: 'Create NSL-BM-01/02/03 in Field survey, then set each one to Verified.',
      done: verifiedBenchmarks >= 3,
      screen: 'surveying',
      evidence: `${verifiedBenchmarks} verified of ${controlPoints.length || 3} control points`
    },
    {
      id: 'terrain',
      title: 'Attach terrain DEM',
      hint: 'Open Map intelligence and use “Addis Ababa baseline” to clip the Copernicus DEM to the site.',
      done: terrainReady > 0,
      screen: 'gis',
      evidence: terrainReady > 0 ? `${terrainReady} terrain survey ready` : 'No terrain survey yet'
    },
    {
      id: 'map',
      title: 'Map, cut & fill, georeferencing',
      hint: 'Save the site polygon, run the earthworks balance, then fit the three alignment pairs.',
      done: workspaces.length > 0 && datasets.length > 0 && earthworks.length > 0 && georeferencing.length > 0 && alignment.length >= 3,
      screen: 'gis',
      evidence: `${datasets.length} dataset(s) · ${earthworks.length ? 'cut & fill saved' : 'no balance'} · ${alignment.length}/3 alignment pairs`
    },
    {
      id: 'commercial',
      title: 'BOM & progress',
      hint: 'Seed or import the take-off, price the rates, then record physical progress.',
      done: takeoff.length > 0 && bomRows.length > 0 && progressRows.length > 0,
      screen: 'quantity-survey',
      evidence: `${takeoff.length} take-off line(s) · ${latestProgress.toFixed(1)}% physical progress`
    },
    {
      id: 'programme',
      title: 'Programme schedule',
      hint: 'Import the Microsoft Project plan (or the sample XML) so dates and weights sit beside the site records.',
      done: scheduleRows.length > 0,
      screen: 'schedule',
      evidence: scheduleRows.length > 0 ? `${scheduleRows.length} tasks in the programme` : 'No programme imported yet'
    },
    {
      id: 'assurance',
      title: 'Risk, fraud & MoR tax audit',
      hint: 'Run a payment check on Risk & fraud, read the tax working papers on the MoR screen, then confirm the trail in Audit trail.',
      done: blockedPayments > 0 && auditEvents.length > 0,
      screen: 'tax-audit',
      evidence: `${fraud.length} check(s) · ${blockedPayments} blocked · ${auditEvents.length} audit event(s)`
    }
  ];

  const done = steps.filter(step => step.done).length;

  return {
    project,
    steps,
    completed: done,
    total: steps.length,
    percent: Math.round((done / steps.length) * 100),
    stats: {
      verifiedBenchmarks,
      terrainReady,
      datasets: datasets.length,
      alignmentPairs: alignment.length,
      takeoffLines: takeoff.length,
      physicalProgress: latestProgress,
      scheduleTasks: scheduleRows.length,
      fraudChecks: fraud.length,
      blockedPayments,
      auditEvents: auditEvents.length
    }
  };
}

module.exports = {
  DEMO_PROJECT,
  BUILDING,
  CONTROL_POINTS,
  SITE_POLYGON,
  KOBO_QUOTES,
  DEMO_BOQ_ITEMS,
  DEMO_CERTIFICATES,
  DEMO_UNCLAIMED_MEASUREMENTS,
  DEMO_DOCUMENTS,
  surveyedFootprint,
  demoBuildingGltf,
  seedNefasSilkDemo,
  tourStatus
};
