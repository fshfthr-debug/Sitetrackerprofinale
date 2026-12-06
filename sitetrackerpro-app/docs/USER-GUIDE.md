# SiteTrackerPro — User Guide

A practical guide to the software: what each feature is for, where to use it, and how to use it on a real site.

---

## 1. What this software is for

SiteTrackerPro keeps **one record per construction project** that holds the field evidence, the spatial picture, the model, the quantities and the money, so that a payment decision can be checked instead of argued about.

It answers five questions for any project:

1. **Where is the site, and what did we measure there?** — control points, survey, terrain.
2. **What are we building, and does the drawing match the ground?** — map, GIS layers, BIM model, georeferencing.
3. **How much of it is there?** — take-off, quantities, bill of quantities.
4. **How much is built, and how much has been spent?** — progress and budget.
5. **Should this invoice be paid?** — the three-factor delivery check and the audit trail.

It is built for Ethiopian site practice: ETB, Ethiopian standard materials, Addis Ababa context, Amharic/Afaan Oromo/Tigrinya/Somali alongside English, and cut & fill in the units a supervisor uses.

**Who it is for**

| Role | What they use it for |
| --- | --- |
| Site engineer / surveyor | Control points, total station work, terrain, drawing on the map, georeferencing. |
| Quantity surveyor | Take-off, priced bill, materials and rates, BOM, machinery rates. |
| Site manager / supervisor | Progress entries, risk flags, payment checks, the portfolio view. |
| Owner / consultant | Overview, progress against spend, audit trail, approvals. |
| Administrator | Accounts, roles, language, storage and settings. |

---

## 2. Before you start

### Sign in

The sign-in screen asks for work email and password. **Forgot password** sends a reset link; **Create one** registers a new account. If your account has two-factor authentication switched on, a six-digit code is asked for after the password.

**Account** (in the Workspace group of the menu) is where you change the password and turn 2FA on or off.

### Choose your language

The language button in the top bar lists **English, አማርኛ, Afaan Oromoo, ትግርኛ, Soomaali**. The choice is remembered in this browser, so a shared tablet stays in the language the last person left it in.

Two rules worth knowing:
- The interface changes; **your data does not**. A project named "Bole Tower" is still "Bole Tower" in every language, and so are amounts and codes.
- If a phrase has not been translated yet it falls back to English rather than showing a blank.

### Everything belongs to a project

Nearly every screen needs an active project. It is chosen in the **top bar** and shown as `Project` on each screen. If no project is active you get a short explanation with two ways out: **Create a project** and **Open projects**. Nothing is lost — the screens simply refuse to show you a mixture of all projects.

1. **New project** — name, location, client, budget, start date.
2. The project becomes active.
3. Every module you open afterwards reads and writes that project.

---

## 3. The work this software is built around

The screens follow the order evidence is actually produced. You do not have to use all five steps, but each one is stronger because of the one before it.

```
1. CAPTURE          Field survey → control points, survey points, DEM
        ↓
2. PLACE            Map & GIS → georeference, layers, align the drawing to control
        ↓
3. MODEL            3D BIM / IFC → open the model, check levels and elements
        ↓
4. QUANTIFY         Cost & Quantities → take-off, prices, bill of quantities
        ↓
5. VERIFY           Payment assurance → progress vs spend, risk flags, payment decision
```

The **Overview** screen shows this chain as `Evidence chain` with the state of each link, so you can see where a project has stopped.

---

## 4. Screen by screen

### 4.1 Overview

**What it is:** the portfolio at a glance.

**When to use it:** every morning, and before a progress meeting.

**What it shows:**
- Active projects and how many carry a site location.
- Recorded portfolio value in ETB, open risk flags, field reporting percentage.
- **Modules** — the five module cards, each with a *Learn more* button.
- **Needs attention** — what changed, what is missing, what to do next.
- **Project portfolio** — status, value and the next step per site.
- **Commercial control** — physical progress against recorded spend.
- **Site AI** summary and the **Evidence chain**.

**Tip:** a card that reads *Not recorded* is not an error — it means the evidence for that link has not been entered yet, and the guidance under it says which screen supplies it.

---

### 4.2 Projects, New project, Project details

**What they are:** the project register.

**When to use them:** at the start of a job, and whenever the commercial facts change (budget, client, dates).

**How:**
1. **New project** → fill name, location, client, budget, start date.
2. **Projects** lists every job; click a row to open it.
3. **Project details** shows the record and its progress history, and switches the active project.

**Output:** the record every other screen reads.

---

### 4.3 Map & GIS

**What it is:** the spatial workspace — where the site is, what is around it, and what has been measured and drawn on it.

**When to use it:** to check a coordinate, to measure a distance or an area, to draw a design polygon, to compare a drawing against survey control, to make a print for a meeting.

#### The screen

| Area | What it holds |
| --- | --- |
| Tool rail (left) | The seven map tools, with keyboard shortcuts |
| Search bar | Find a feature, a layer or a place |
| Layer drawer (left, `Layers`) | Project layers and assets; toggle, style, order, attribute table |
| Inspector (right, `Inspector`) | The selected feature's attributes; clash and clearance checks |
| Contextual toolbar (under the tabs) | Options for the active tool: mode, snap, units, readout, **Undo**, **Clear**, **Finish** |
| Telemetry bar (bottom) | Project, LAT/LNG, UTM easting/northing, elevation, zoom, scale, layer count, base map, theme, CRS |

#### The seven tools

| Tool | Key | What it does | Use it when |
| --- | --- | --- | --- |
| **Select / Inspect** | V | Click a feature to read its attributes. | Checking what a line or point actually is. |
| **Pan** | H | Drag the map. | Looking around the site. |
| **Measure Distance / Area** | M | Click points, double-click to finish; distance, perimeter and area in metres/hectares or feet/acres. | Checking a boundary, a haul route, a footprint. |
| **Draw Polygon / Point** | D | Draw a design shape or mark a point. | Marking a proposed building, a stockpile, a hazard. |
| **Cut / Fill Volume** | C | Draw a polygon, then compute volumes against a DEM and a design elevation. | Earthworks quantities. |
| **Clash Check** | K | Check clearance between layers, or slope hazards. | Before signing off a layout. |
| **Georeference** | G | Fit a raster or a drawing to survey control using alignment pairs. | Placing an old drawing or a model on the map. |

#### Drawing, undoing, clearing

While a drawing tool is active:

- **Click** places a point; **double-click** finishes.
- **Undo** (in the contextual toolbar) or **Ctrl+Z / ⌘Z** removes the last point — press again to remove the one before. This is the fix for a mis-click; you never have to redraw the whole shape.
- **Clear** drops the whole sketch and starts again.
- **Finish** commits the shape to its tool (a measurement readout, a cut & fill polygon, an annotation).
- Switching tools also clears the sketch, so you cannot leave a half-drawn shape behind.

#### Layers, attributes and analysis

- **Layers** — the project's layers and assets. Import GeoJSON, CSV or DXF; export GeoJSON, CSV, DXF, KML or Shapefile; style a layer, reorder it, hide it.
- **Attribute table** — the same records as a table, for sorting and checking.
- **Analysis** — buffer, clip and intersect, and saved spatial queries that re-run against the current data.
- **Inspector** — the selected feature's properties, plus the clash check (safe distance, or slope) and its results.
- **Ethiopia coverage** — regions, and where projects sit in the country.
- **OSM explorer** — look up nearby OpenStreetMap features (roads, buildings) and preview them before importing.
- **Print layout** — compose a sheet with title, scale bar, north arrow, legend and the map capture; print or save as PDF.

#### Basemaps and CRS

The base map and theme are chosen in the top bar. Coordinates are shown in WGS84 latitude/longitude and in the projected UTM grid (37N or 38N) at the same time, so a survey coordinate can be checked against a drawing without a separate conversion. Data imported in another CRS is reprojected on import; the status bar always shows the working CRS.

---

### 4.4 Terrain & Survey

**What it is:** the ground itself.

**When to use it:** setting out, checking levels, computing earthworks, and giving the map a surface.

**Control points**
- Add a point: name, easting/northing or lat/long, elevation, status.
- Import from CSV (field file, total station export).
- Each point keeps a history, so a moved or recomputed point is traceable.

**Terrain (DEM)**
- Upload a `.tif` / `.tiff` DEM in EPSG:4326 or EPSG:32637, or load the bundled 30 m Copernicus window for Addis Ababa (a 600 m × 600 m block, for orientation and slope screening — not a survey).
- From a loaded DEM the server produces **contours**, **hillshade**, **slope**, **aspect** and **benchmarks**.
- **Cut & fill** compares the existing surface with a design surface: cut, fill, net balance, cell count and the elevation range, with CSV export.

---

### 4.5 3D BIM / IFC

**What it is:** the model, next to the records it describes.

**When to use it:** to confirm what is being built, to check a level, to cut a section, to measure a model, and to take quantities from it.

**How:**
1. **BIM import** → upload IFC 2x3, IFC4, GLB/glTF or DWG. DWG is converted on the server; files up to 25 MB open directly in the browser.
2. The model appears in **3D BIM / IFC** (and in **Digital twin**).
3. Use orbit/pan/zoom, the **level** list to isolate a floor, the **section** plane to cut through, and **measure** to check a dimension.
4. Click an element to read its identity and properties — the same identity the take-off will use.

**Place it on the map:** a model alone has no location. Place it with georeferencing (alignment pairs) and it draws at its true position on the map, at true size.

---

### 4.6 Cost & Quantities

**What it is:** turning what was built into what it costs.

**When to use it:** before procurement, and before every payment certificate.

**Take-off**
- Import a CSV take-off (description, unit, quantity, rate) or generate quantities from the model.
- Rows without a rate are flagged: a price that has not been confirmed cannot become a certified amount.
- Compare model/BIM quantities (expected) against surveyed quantities (measured) and inspect the difference before approving.

**Materials**
- The **Ethiopian standard library**: 80+ records across Foundation, Structural, Masonry, MEP, Finishes, Roofing and Safety, with Amharic and Afaan Oromo names.
- The library opens in the language of the interface; the **English — አማ / ORO** button shows all three names on one line for a storekeeper and an engineer reading the same row.
- Add **custom materials** for local suppliers. Search by English, Amharic or Afaan Oromo name.
- The **live regional price feed** shows supplier quotes from the field and the daily market index next to the 14-day median benchmark for the zone.

**Machinery & fleet**
- Rates and fuel burn for earthmoving, hauling, concreting, lifting and power plant.
- Daily logs per project: machine, hours, trips, fuel, operator.
- Every log passes server-side checks (hours in a shift, litres burned, trips physically possible). A failed check is a flag to explain, not an accusation.

**Bill of quantities**
- Generate the BOM from the take-off, price it from the library and rates, then export for procurement or the certificate.

---

### 4.7 Measurements

**What it is:** what was measured on site, per BOQ line and per period — the input a certificate is valued from.

**When to use it:** at every valuation, and whenever a quantity needs correcting.

**How:**
1. Delivery → **Measurements**. Pick the BOQ line, the period start and end, and the quantity; add a note and, if you have one, evidence.
2. The register keeps history: a correction is a **new negative row with a note**, never an edit of the old one. A negative quantity without a note is refused.
3. Each line shows its **unclaimed** quantity — the amount the next certificate will actually pick up.
4. A quantity already on a certificate is locked; a line on a variation that is not approved cannot be measured.

---

### 4.8 Contract terms

**What it is:** the money rules a project's certificates are calculated with.

**When to use it:** before the first certificate, and whenever the contract is amended.

It holds the **retention** percentage and its cap, the **advance** and the percentage recovered from each certificate, **VAT** (on gross, or on gross less retention), **withholding** and other deductions.

Two things worth knowing:
- A certificate **freezes the terms it was drafted with**, so changing the terms later cannot rewrite one that has been signed. A change affects the next certificate.
- Saving terms is an admin action.

---

### 4.9 Payment certificates

**What it is:** the document that turns measured work into an amount payable.

**When to use it:** monthly, or at each milestone.

**How:**
1. Delivery → **Certificates**, set the period, then **Draft a certificate**. Every unclaimed measurement in that period is valued at its line's contract rate.
2. Read the totals down the certificate: gross value of work, less retention, less advance recovery, plus VAT, less withholding, less other deductions — the **net payable**.
3. **Warnings** appear above the totals when a line is measured beyond its contract quantity, the retention cap is reached, or the advance is fully recovered. They do not block you; they are what the approver needs to see.
4. Recorded more measurements? **Recalculate draft** rebuilds the lines from the unclaimed ones.
5. **Submit for approval** locks the draft. It cannot be recalculated after this.
6. **Approve** (which checks the certificate reconciles) or **Reject** with a reason. A rejected certificate ends there — its measurements go back to the register so a corrected certificate can certify them.
7. **Mark as paid** records the net payable as received today.

The register beside the certificate lists every certificate with its period, status, gross, net and cumulative value. Drafting and every status step are admin actions.

---

### 4.10 Payment assurance

**What it is:** the gate between "work done" and "money out".

**When to use it:** at every valuation, and before signing any invoice.

**Progress & budget**
- Record physical progress (%) with a date. Entries are kept as a history, so a variance can be read rather than remembered.
- Compare progress with recorded spend; the budget forecast projects where the project lands if the current rate continues.

**Risk & fraud — the delivery check**

Each invoice is scored on three factors. A factor scores 0 inside its tolerance (ordinary trade variation) and rises to its cap at its saturation point. The caps add up to 100, so the total reads as a confidence percentage and every point traces back to one factor.

| Factor | Cap | Tolerance | Full cap at |
| --- | --- | --- | --- |
| Unit price vs market price | 75 | 5% | 20% over market |
| Delivered quantity vs expected | 20 | 5% | 25% short or over |
| Delivery date vs expected date | 8 | 1 week | 5 weeks late |

- **70 points or more blocks payment.**
- The score, the three factors and the amount invoiced above expectation are stored with the check.
- A high score **flags an invoice for review — it is not proof of fraud.** The screen shows the arithmetic so the supplier can be answered.

**Audit trail**
- Every upload, edit, verification, role change and export is recorded with who, what and when, and can be exported as CSV. Use it when a decision has to be explained months later.

---

### 4.11 Team & access, Account

- **Team & access** — invite accounts and set their role: `admin` (everything, including users), `analyst` (records and analysis), `viewer` (read only).
- **Account** — password, two-factor authentication, profile.

---

### 4.12 Site AI

**What it is:** a drawer that answers questions about the records on screen — *what is the budget utilisation, which layers are empty, what should I do next on this project*.

**When to use it:** when you are new to a screen, or when you want a summary before a meeting.

It answers from the current project record and replies in the language you are using. It does not invent numbers: if the record has nothing, it says so.

---

### 4.13 Feature guides (the `?` button)

Every major screen has a guide: **why this screen exists**, **how to use it**, and **what to watch for**, with links to the related screens. Open it with the `?` button, or from **Team → Feature guide** in the command bar. Turn off *Open on first visit* once you know the screens.

---

## 5. Which feature, where

| Situation on site | Use |
| --- | --- |
| "Where exactly is the site?" | Map & GIS → search / place search, telemetry bar |
| "What did the surveyor peg out?" | Field survey → control points (import the total station file) |
| "Is this boundary the right one?" | Map & GIS → Measure Distance/Area |
| "How much earthwork is here?" | Terrain → DEM, then Map & GIS → Cut/Fill Volume |
| "Does this drawing sit on the ground correctly?" | Map & GIS → Georeference (alignment pairs, preview, apply) |
| "What is being built on level 3?" | 3D BIM / IFC → levels, section plane |
| "How much concrete is in the model?" | 3D BIM / IFC → element take-off, then Cost & Quantities |
| "What does this material cost this month?" | Materials → live regional price feed, benchmark |
| "What is this machine costing per hour?" | Machinery & fleet → catalogue, then daily logs |
| "Is this invoice fair?" | Payment assurance → risk & fraud delivery check |
| "Is the contractor's progress claim believable?" | Progress & budget → progress history vs spend |
| "What have we measured this month?" | Measurements → register, unclaimed quantity per line |
| "How did they reach this net payable?" | Certificates → the totals rows under the selected certificate |
| "Why is this certificate held up?" | Certificates → its status, its warnings, and the rejection reason |
| "What retention and VAT apply to this contract?" | Contract terms |
| "Who changed this number?" | Audit trail |
| "What should I look at first today?" | Overview → Needs attention |
| "I need a map for the meeting" | Map & GIS → Print layout |
| "I misplaced a point while drawing" | Map & GIS → **Undo** or Ctrl/Cmd+Z |

---

## 6. Controls and shortcuts

| Control | Where | Does |
| --- | --- | --- |
| `⌘K` / `Ctrl+K` | Everywhere | Command palette: jump to a screen or run an action |
| `V` / `H` / `M` / `D` / `C` / `K` / `G` | Map | Select, Pan, Measure, Draw, Cut/Fill, Clash, Georeference |
| `Ctrl+Z` / `⌘Z` | Map, while drawing | Undo the last point |
| `N` | Command bar | New project |
| `L` | Command bar | Toggle the layer & asset tree |
| `F` | Command bar | Fit the project extent |
| `P` | Command bar | Print layout |
| `?` | Command bar | Feature guide |
| Double-click | Map, drawing | Finish the current shape |

---

## 7. What the software does not do

Knowing the limits avoids wrong decisions:

- **It does not measure for you.** Every number is as good as the control points, the DEM or the model behind it. The Addis Ababa baseline DEM is 30 m Copernicus data — for orientation and screening, not for setting out.
- **A risk score is a flag, not a verdict.** 70 points blocks payment until someone explains it; it is not proof of fraud.
- **A price with no rate cannot be certified.** Unpriced rows are deliberately visible rather than assumed.
- **A rejected certificate stays rejected.** Rejecting returns its measurements to the register; the fix is a new certificate for the period, not reopening the old one.
- **Certificates cannot be printed yet**, there is no variations screen, and **Mark as paid records the whole net payable as one receipt** — partial payments are not in the app.
- **Model quantities are only as good as the model.** Compare them with surveyed quantities before approving.
- **Translations follow the interface, not your data.** Names you type stay exactly as you typed them.
- **The Tigrinya and Somali interfaces use English material names**, because the material library has Amharic and Afaan Oromo names only.

---

## 8. If something looks wrong

| What you see | What it means | What to do |
| --- | --- | --- |
| A screen says *No project is active* | The screen needs an active project | Pick one in the top bar, or create it |
| A material list is empty | The library has not been seeded on this server | Ask the administrator to load `database/schema.sql` |
| A button is greyed out | Its precondition is missing (no vertex, no rate, no project) | Read the note next to it |
| Numbers read *—* | Nothing recorded yet, or the cursor is off the map | Enter the record, or move the cursor over the map |
| A word is still in English in another language | That phrase has no translation yet | Report it; missing phrases always fall back to English, never blank |
| The session ends unexpectedly | The sign-in token expired | Sign in again; your records are unchanged |

---

*SiteTrackerPro — TIMONA Geospatial and Surveying. This guide describes the software as shipped in this repository.*
