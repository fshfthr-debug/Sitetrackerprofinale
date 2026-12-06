'use strict';

// The reference programme for the Nefas Silk demo project.
//
// Kept as data rather than a file the seeder reads: the container starts from whatever was
// copied into the image, and a seeding step that depends on a relative path is a seeding step
// that fails on the day it matters. A Microsoft Project XML export of this programme imports
// with the same dates, weights and predecessors, so a demonstration can still be run from a
// plan file exported out of Project.
//
// Weighted by duration, the activities come to 18.0% complete, which is the physical progress
// the rest of the demo records.

const NEFAS_SILK_SCHEDULE = [
  {
    "wbs": "1",
    "level": 1,
    "name": "Enabling works and mobilisation",
    "start": "2026-01-05",
    "finish": "2026-02-03",
    "days": 30,
    "percent": 100,
    "predecessors": null,
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "1.1",
    "level": 2,
    "name": "Site establishment, hoarding and signage",
    "start": "2026-01-05",
    "finish": "2026-01-14",
    "days": 10,
    "percent": 100,
    "predecessors": "1 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "1.2",
    "level": 2,
    "name": "Setting out from benchmarks NSL-BM-01 to NSL-BM-03",
    "start": "2026-01-15",
    "finish": "2026-01-19",
    "days": 5,
    "percent": 100,
    "predecessors": null,
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "1.3",
    "level": 2,
    "name": "Temporary power, water and dewatering",
    "start": "2026-01-20",
    "finish": "2026-02-03",
    "days": 15,
    "percent": 100,
    "predecessors": null,
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "2",
    "level": 1,
    "name": "Excavation and earthworks",
    "start": "2026-02-04",
    "finish": "2026-03-15",
    "days": 40,
    "percent": 100,
    "predecessors": "1 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "2.1",
    "level": 2,
    "name": "Bulk excavation to formation level (cut 6,000 m3)",
    "start": "2026-02-04",
    "finish": "2026-02-28",
    "days": 25,
    "percent": 100,
    "predecessors": "5 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "2.2",
    "level": 2,
    "name": "Fill and compaction to design level (fill 2,400 m3)",
    "start": "2026-03-01",
    "finish": "2026-03-15",
    "days": 15,
    "percent": 100,
    "predecessors": null,
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "3",
    "level": 1,
    "name": "Substructure and raft foundation",
    "start": "2026-03-16",
    "finish": "2026-05-14",
    "days": 60,
    "percent": 40,
    "predecessors": "5 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "3.1",
    "level": 2,
    "name": "Blinding and waterproofing membrane",
    "start": "2026-03-16",
    "finish": "2026-03-25",
    "days": 10,
    "percent": 100,
    "predecessors": "8 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "3.2",
    "level": 2,
    "name": "Raft reinforcement and concrete",
    "start": "2026-03-26",
    "finish": "2026-04-24",
    "days": 30,
    "percent": 40,
    "predecessors": null,
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "3.3",
    "level": 2,
    "name": "Basement retaining walls and backfill",
    "start": "2026-04-25",
    "finish": "2026-05-14",
    "days": 20,
    "percent": 10,
    "predecessors": null,
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "4",
    "level": 1,
    "name": "Superstructure G+6 frame",
    "start": "2026-05-15",
    "finish": "2026-10-01",
    "days": 140,
    "percent": 2,
    "predecessors": "8 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "4.1",
    "level": 2,
    "name": "Column and shear wall construction",
    "start": "2026-05-15",
    "finish": "2026-07-03",
    "days": 50,
    "percent": 6,
    "predecessors": "12 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "4.2",
    "level": 2,
    "name": "Suspended slabs, levels 1 to 6",
    "start": "2026-07-04",
    "finish": "2026-09-11",
    "days": 70,
    "percent": 0,
    "predecessors": null,
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "4.3",
    "level": 2,
    "name": "Stair cores and lift shaft",
    "start": "2026-09-12",
    "finish": "2026-10-01",
    "days": 20,
    "percent": 0,
    "predecessors": null,
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "5",
    "level": 1,
    "name": "Blockwork and partitions",
    "start": "2026-10-02",
    "finish": "2026-12-10",
    "days": 70,
    "percent": 0,
    "predecessors": "12 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "5.1",
    "level": 2,
    "name": "External and internal blockwork",
    "start": "2026-10-02",
    "finish": "2026-12-10",
    "days": 70,
    "percent": 0,
    "predecessors": "16 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "6",
    "level": 1,
    "name": "MEP first fix",
    "start": "2026-12-11",
    "finish": "2027-02-08",
    "days": 60,
    "percent": 0,
    "predecessors": "16 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "6.1",
    "level": 2,
    "name": "Electrical, plumbing and HVAC first fix",
    "start": "2026-12-11",
    "finish": "2027-02-08",
    "days": 60,
    "percent": 0,
    "predecessors": "18 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "7",
    "level": 1,
    "name": "Finishes and joinery",
    "start": "2027-02-09",
    "finish": "2027-04-29",
    "days": 80,
    "percent": 0,
    "predecessors": "18 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "7.1",
    "level": 2,
    "name": "Plaster, tiling, painting and joinery",
    "start": "2027-02-09",
    "finish": "2027-04-29",
    "days": 80,
    "percent": 0,
    "predecessors": "20 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "8",
    "level": 1,
    "name": "External works and landscaping",
    "start": "2027-04-30",
    "finish": "2027-06-13",
    "days": 45,
    "percent": 0,
    "predecessors": "20 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "8.1",
    "level": 2,
    "name": "Access road, drainage and landscaping",
    "start": "2027-04-30",
    "finish": "2027-06-13",
    "days": 45,
    "percent": 0,
    "predecessors": "22 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "9",
    "level": 1,
    "name": "Testing, commissioning and snagging",
    "start": "2027-06-14",
    "finish": "2027-06-28",
    "days": 15,
    "percent": 0,
    "predecessors": "22 FS",
    "summary": true,
    "milestone": false
  },
  {
    "wbs": "9.1",
    "level": 2,
    "name": "Testing, commissioning and snag list close-out",
    "start": "2027-06-14",
    "finish": "2027-06-28",
    "days": 15,
    "percent": 0,
    "predecessors": "24 FS",
    "summary": false,
    "milestone": false
  },
  {
    "wbs": "10",
    "level": 1,
    "name": "Practical completion and handover",
    "start": "2027-06-29",
    "finish": "2027-06-29",
    "days": 0,
    "percent": 0,
    "predecessors": null,
    "summary": true,
    "milestone": true
  }
];

module.exports = { NEFAS_SILK_SCHEDULE };
