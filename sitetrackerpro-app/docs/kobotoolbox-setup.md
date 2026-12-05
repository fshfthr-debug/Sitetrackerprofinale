# KoboToolbox supplier price quotes — setup

The form in `forms/kobo-supplier-price-quote.xlsx` asks a supplier for one material price and posts
it to SiteTrackerPro. The server stores the quote in `supplier_daily_prices`, normalises it to a
price excluding VAT, and folds it into the 14-day regional benchmark the Materials screen shows and
Risk & fraud uses to auto-fill a market rate.

Field names and choice codes in the form are the ones `backend/market-prices.js` reads. Renaming a
question or a choice code is what breaks the intake; editing labels is safe.

## 1. Set the shared secret on the server

KoboToolbox posts from its own servers, so it cannot carry a user token. A shared secret in a
request header is the credential.

```bash
# on the server that runs the API
openssl rand -hex 24          # copy the value
```

Add it to the API's environment and restart:

```
KOBO_WEBHOOK_SECRET=<the value you generated>
```

The endpoint **refuses everything while this is unset** (HTTP 503, `kobo_not_configured`) rather
than accept anonymous prices into a benchmark that decides payments. It is in
`backend/.env.example` and `deploy/.env.example` alongside the other optional settings.

## 2. Upload and deploy the form

1. KoboToolbox → **New** → **Upload project** → choose `forms/kobo-supplier-price-quote.xlsx`.
2. Open **Preview** and submit one test quote to confirm the questions and choices read correctly.
3. Click **Deploy**. The form is now collecting.

The form is bilingual (English and Amharic); the language switcher appears in Enketo and
KoboCollect. `price_etb` is per the unit named on the material: **quintal** for cement, **tonne**
for rebar, **sheet** for plywood and EGA roofing. The labels say so; the webhook stores the unit
from the material code, so a price quoted per bag would corrupt the benchmark.

## 3. Connect the REST Service

In the deployed project: **SETTINGS** → **REST Services** → **Register a New Service** (Kobo
versions before 2024 call that button **Add Service**). Fill the configuration window in and click
**Create**.

| Field | Value |
| --- | --- |
| **Name** | `SiteTrackerPro price quotes` — a label inside this project, nothing is sent with it |
| **Endpoint URL** | `https://<your-domain>/api/kobo-price-webhook` |
| **Enabled** | ticked; an unticked service stores its settings but sends nothing |
| **Receive email notifications** | ticked, so a failed delivery emails you instead of failing silently |
| **Type** | `JSON`; the webhook reads the JSON envelope, not XML |
| **Security** | `No Authorization`; the shared secret travels in a custom header, so do not enter Basic Authentication credentials |
| **Select fields subset** | leave empty, which sends every field |
| **Custom HTTP Headers** | **Name** `x-kobo-secret`, **Value** the same secret; click **Add header** to add the row |
| **Add custom wrapper around JSON submission** | off |

The header is two boxes in the current screen (Name and Value). If your Kobo still shows one
single text box, paste `{"x-kobo-secret": "<the same secret>"}` into it: double quotes, exactly
that shape. Either way the header name is lowercase `x-kobo-secret` with one hyphen, and the
endpoint URL must be the public HTTPS address of the API, never `localhost` — Kobo posts from its
own servers, which cannot reach your machine.

Delivery rules worth knowing before you rely on it:

- Kobo sends **only submissions created after the service is enabled**. Existing submissions are
  not backfilled, and editing an old submission sends nothing. Submit a fresh quote to test.
- Kobo retries by itself **only when the API answers 502, 503 or 504**, three attempts at about
  5, 10 and 20 minutes. A 401 or 400 is never retried automatically: fix the cause and use the
  retry action in the service's delivery log.
- A re-sent quote is safe: the webhook is idempotent per submission id, so it updates the same row
  instead of duplicating it.

## 4. Confirm it arrived

1. Submit a quote from Enketo or KoboCollect.
2. Under **SETTINGS** → **REST Services**, open the service to see its delivery log; a successful
   delivery is HTTP **201** with `{ "accepted": 1, "rejected": 0, ... }`.
3. In SiteTrackerPro, **Audit trail** shows a `market.kobo_ingest` event with the stored/refused
   counts.
4. **Materials** shows the quote in the live regional market feed once the zone has a benchmark.

## Field map

| Form field | Stored as | Notes |
| --- | --- | --- |
| `supplier_name` | `supplier_name` | required |
| `supplier_phone` | `supplier_phone` | required, 9–16 digits, `+251` optional |
| `region_zone` | `region_zone` | one of the eight zone codes |
| `material_code` | `material_code` | one of the six material codes |
| `price_etb` | `raw_price_etb` | as quoted, with the VAT answer below |
| `vat_status` | `vat_status` | `INCL_VAT` / `EXCL_VAT`; the comparison price is always ex-VAT |
| `stock_status` | `stock_status` | `OUT_OF_STOCK` quotes are stored but excluded from the benchmark |
| `gps_location` | `latitude` / `longitude` | arrives as Kobo's `_geolocation` |
| — | `submitted_at` | Kobo's `_submission_time` |

The webhook also accepts the older spellings the parser knows (`price`, `unit_price`, `phone`,
`zone`, `material`, and so on), so an existing form keeps working — but the choice codes must map
to a known zone and material, otherwise the submission is refused with a reason.

## Limits and troubleshooting

- At most **500 submissions** per request and **60 requests per minute** per address.
- The secret is compared in constant time; a wrong header is logged as a failed
  `market.kobo_ingest` event and returns **401** `bad_webhook_secret`.
- A **400** with a non-empty `errors` array means individual submissions were refused. The reason
  names the field: unknown `region_zone`, unknown `material_code`, a non-positive price, or a
  `vat_status` that does not say whether VAT is included. Nothing is guessed, because guessing VAT
  shifts every benchmark by 15%.

| Response | Meaning | Fix |
| --- | --- | --- |
| 503 `kobo_not_configured` | `KOBO_WEBHOOK_SECRET` is empty on the server | set it and restart |
| 401 `bad_webhook_secret` | header missing or different | paste the same value into Kobo's custom headers |
| 400 `No submissions in the request body` | Kobo sent an empty envelope | check the REST Service **Type** is JSON |
| 413 | more than 500 submissions in one delivery | split the batch (rare for field quotes) |
| 201 with `rejected > 0` | some rows had bad values | read `errors[].reason`; the good rows were stored |

A 503 is the one failure Kobo fixes on its own: it retries for about 20 minutes. If the secret is
still unset after that, retry the delivery by hand once it is. A 401 or 400 stops there and needs a
manual retry from the delivery log, so send a new quote rather than waiting.

## Rotating the secret

Generate a new value, update `KOBO_WEBHOOK_SECRET` and the Kobo REST Service header, then restart
the API. Quotes that arrive between the two changes are refused with **401**; because Kobo does not
retry a 401, they appear in the delivery log and need a manual retry once both sides match. Nothing
is stored with the old secret.
