SiteTrackerPro — Programme schedule (WBS) + Peachtree export
============================================================
Awash Tatariwoch 2026 pitch build

NOTE — THIS HANDOVER IS NOW OUT OF DATE IN TWO PLACES
  Payment certificates have shipped since it was written (contract terms, the rated
  contract BOQ, measurements and the draft-to-paid workflow). So:
    - the backend suite is 295 tests, not the 257 quoted below (283 pass; the other
      12 are the payment-certificate tests, which skip unless TEST_DATABASE_URL or
      DATABASE_URL names a database);
    - an existing database now does need SQL run by hand for those tables -
      database/migrations/, four files in filename order, the last being
      2026-12-06-backfill-member-company.sql. A fresh database still
      gets everything from database/schema.sql. See DEPLOYMENT.md section 10.
  Everything else here describes the schedule and Peachtree work as it was built.

WHAT THIS ADDS
---------------

1. Programme schedule & WBS  (new screen: Delivery -> Schedule & WBS)
   - Imports Microsoft Project XML (File > Save As > "XML Format (*.xml)").
   - Reads tasks, WBS codes, outline levels, start/finish dates, durations,
     percent complete, milestones and predecessors (type + lag).
   - Draws a Gantt from the plan's own dates, with summary bars, a progress
     fill, milestone diamonds and a "today" line.
   - Re-importing replaces the whole programme in one transaction, so a
     re-baseline never leaves two plans on screen.
   - Four figures at the top: activities, plan window (days), weighted
     percent complete, and activities past their finish date and still open.
   - The demo seeder now writes the same 26-task Nefas Silk programme, so the
     Gantt is populated the moment "Load Complete Nefas Silk Demo Project"
     finishes. It also adds a "Programme schedule" step to the tour.

2. Peachtree (Sage 50) journal export  (MoR tax audit screen)
   - New button: "Peachtree journal (CSV)".
   - Writes a balanced double-entry journal, four lines per released invoice:
       Dr 5100 Construction cost            invoiced value
       Dr 1410 Input VAT recoverable (15%)  VAT
       Cr 2100 Accounts payable — suppliers value + VAT - withholding
       Cr 2200 Withholding tax payable (2%) withholding
   - Held invoices are deliberately left out: a disputed cost must not reach
     the ledger. The screen reports how many were held.
   - Amounts are plain "1234567.00" (no thousands separators), dates are
     YYYY-MM-DD, and any description containing a comma is quoted — the three
     things that break a Peachtree import.

3. Localisation
   The programme screen is translated into Amharic and Afaan Oromoo (plus
   English fallback), and the new menu entry is translated in all five
   interface languages: English, አማርኛ, Afaan Oromoo, ትግርኛ, Soomaali.

WHAT TO DO WITH THESE FILES
---------------------------

Copy the folders onto your project root (C:\Users\LEGION\Downloads\sitetrackerpro\
sitetrackerpro-app-source11), keeping the folder structure. Every file here is a
complete file, not a patch — except one:

  >>> backend/backend-v3-enhanced.js is NOT in this zip. <<<

Your repository has commit 36397bf (the safe Proxy around the optional helper
modules) and this build started from an older snapshot, so shipping that file
would undo your fix and stop the container booting on Render. Open
HANDOVER-EDITS.md and make the three insertions by hand — they are copy-paste,
nothing is removed.

Everything else is a straight replace.

Then, in Git Bash (or PowerShell, same commands):

    cd backend
    npm test                     # expect 257 passing
    node --check backend-v3-enhanced.js

    cd ../frontend
    CI=false npm run build       # CRA, ~3 minutes

Commit and push. Render redeploys from main; ensureSchema() creates the new
project_schedule_tasks table on the first boot after the deploy — there is no
SQL to run on Neon.

TRYING IT
---------

As an admin:
  1. Command bar -> "Project guide" -> Load Complete Nefas Silk Demo Project.
     The programme arrives with the rest of the reference project.
  2. Delivery -> Schedule & WBS. Bars are positioned from the plan dates;
     progress 18.0%, weighted by duration, matches the progress screen.
  3. Re-import a plan live: export a plan from Microsoft Project
     (File > Save As > "XML Format (*.xml)") and import it. The sample file this
     handover used to ship, demo/nefas-silk-schedule.xml, has been removed; the
     programme the seeder writes in backend/demo-schedule.js is the reference
     for the XML shape the parser expects.
  4. Assurance -> MoR tax audit -> "Peachtree journal (CSV)". The notice under
     the header states the line count and that debits equal credits.

HOW IT WAS VERIFIED — AND WHAT WAS NOT
--------------------------------------

Verified in this workspace:
  - backend: 257 tests pass (`cd backend && npm test`), including 8 new ones
    covering the XML parser (entities, IsNull rows, unnamed tasks, WBS derived
    from outline levels, predecessor lag, the 2,000-task cap) and the journal
    (balanced totals, held invoices excluded, comma quoting).
  - the server boots on PORT=10000 exactly as Render starts it, and /health
    answers HTTP 200 with the new module loaded.
  - the three new endpoints answer 401 without a token, so nothing is exposed.
  - frontend: `CI=false npm run build` succeeds with no warning from the new
    files.

Not verified here:
  - The live Render deployment. This machine has no access to your service URL
    (and you quite rightly did not paste it), so /health there, the demo seed
    and a real sign-in were not exercised.
  - The seed itself end to end: there is no PostgreSQL instance in this
    workspace (DATABASE_URL is unset, port 5432 refuses connections), so the
    insert into project_schedule_tasks has never run against a real database.
  - A real Microsoft Project export. The parser was tested against Project's
    documented XML shape, which the reference programme in
    backend/demo-schedule.js is written in.
    If you export a real .mpp and something is off, send it and it will be
    fixed against that file.
  - The Peachtree import itself: the CSV is standard and balanced, but Sage 50
    was not available to import it.
  - Any screen in a browser.

CHECK THE LIVE DEPLOYMENT YOURSELF (copy-paste)
-----------------------------------------------

Git Bash:
    curl -s https://YOUR-SERVICE.onrender.com/health | head -c 300

PowerShell:
    (Invoke-WebRequest https://YOUR-SERVICE.onrender.com/health).Content | Select-Object -First 1

Expect status "SiteTrackerPro v3.0 Enhanced - Backend Running". Then sign in as
an admin and load the demo from the command bar.

FILES
-----

backend/schedule.js                     new — XML parser, storage, routes
backend/demo-schedule.js                new — the 26-task Nefas Silk programme
backend/test/schedule.test.js           new — 8 tests
backend/tax-audit.js                    journal builder added
backend/demo-project.js                 seeds the programme + a tour step
backend/audit.js                        'upload.schedule' event + label
frontend/src/components/ScheduleScreen.jsx   new — the Gantt screen
frontend/src/components/TaxAuditScreen.jsx   Peachtree button
frontend/src/App.jsx                    route for the new screen
frontend/src/shell/AppShell.jsx         nav entry
frontend/src/shell/CommandBar.jsx       command palette entries
frontend/src/i18n/translations.js       nav.schedule (en, am, om)
frontend/src/i18n/so.js                 nav.schedule (Somali)
frontend/src/i18n/ti.js                 nav.schedule (Tigrinya)
frontend/src/i18n/ui/part32.js          new — the screen in am / om
demo/nefas-silk-schedule.xml            removed — export a plan from Project instead
HANDOVER-EDITS.md                       the three edits for backend-v3-enhanced.js
