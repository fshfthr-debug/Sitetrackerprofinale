-- ==================== SITETRACKERPRO v3.0 ENHANCED DATABASE SCHEMA ====================
-- This schema includes all original tables PLUS new 3D, earthworks, and materials tables

-- Users table
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password VARCHAR(255) NOT NULL,
  full_name VARCHAR(255),
  company VARCHAR(255),
  -- viewer reads, analyst edits project data, admin also deletes and manages accounts.
  -- Enforced by verifyToken() in the backend; see ensureSchema() for the migration.
  role VARCHAR(20) NOT NULL DEFAULT 'viewer',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Projects table
CREATE TABLE IF NOT EXISTS projects (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  budget DECIMAL(15,2),
  location VARCHAR(255),
  timeline VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- BIM Models table
CREATE TABLE IF NOT EXISTS bim_models (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  file_name VARCHAR(255),
  file_path VARCHAR(500),
  file_type VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- BIM Components table
CREATE TABLE IF NOT EXISTS bim_components (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  component_name VARCHAR(255),
  material_type VARCHAR(100),
  quantity DECIMAL(10,2),
  unit VARCHAR(50),
  phase VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== NEW: SURVEYING & EARTHWORKS TABLES ====================

-- Surveying Control Points table (NEW)
CREATE TABLE IF NOT EXISTS surveying_control_points (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  name VARCHAR(120),
  latitude DECIMAL(10,8),
  longitude DECIMAL(11,8),
  benchmark_elevation DECIMAL(10,2),
  is_benchmark BOOLEAN DEFAULT FALSE,
  vertical_datum VARCHAR(80),
  ground_level DECIMAL(10,2),
  floor_level DECIMAL(10,2),
  foundation_depth DECIMAL(10,2),
  building_footprint DECIMAL(10,2),
  status VARCHAR(20) NOT NULL DEFAULT 'submitted',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Append-only audit trail for control-point statuses. Actor names and emails are
-- snapshotted so the history remains readable after an account is renamed/deleted.
CREATE TABLE IF NOT EXISTS control_point_status_history (
  id SERIAL PRIMARY KEY,
  control_point_id INTEGER REFERENCES surveying_control_points(id) ON DELETE SET NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  from_status VARCHAR(20),
  to_status VARCHAR(20) NOT NULL,
  changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_by_name VARCHAR(255),
  changed_by_email VARCHAR(255),
  source VARCHAR(20) NOT NULL DEFAULT 'status',
  note VARCHAR(500),
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_control_point_status_history_point
  ON control_point_status_history(control_point_id, changed_at DESC);

-- Earthworks Calculations table (NEW)
CREATE TABLE IF NOT EXISTS earthworks_calculations (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  cut_volume DECIMAL(15,2),
  fill_volume DECIMAL(15,2),
  net_volume DECIMAL(15,2),
  calculated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== NEW: MATERIALS DATABASE TABLES ====================

-- Ethiopian Materials Standards table (NEW)
CREATE TABLE IF NOT EXISTS materials_ethiopian_standards (
  id SERIAL PRIMARY KEY,
  material_type VARCHAR(255) NOT NULL,
  -- Optional local-language names. English stays the record's identity; these are how the
  -- same material is searched and shown in Amharic and Afaan Oromo. NULL means "not
  -- translated yet", which the interface treats as English-only.
  name_am VARCHAR(255),
  name_om VARCHAR(255),
  category VARCHAR(100),
  unit VARCHAR(50),
  standard_quantity DECIMAL(10,2),
  cost DECIMAL(10,2),
  notes TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Custom Materials table (NEW)
CREATE TABLE IF NOT EXISTS materials_custom (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  material_type VARCHAR(255),
  name_am VARCHAR(255),
  name_om VARCHAR(255),
  category VARCHAR(100),
  unit VARCHAR(50),
  quantity DECIMAL(10,2),
  cost DECIMAL(10,2),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== MARKET PRICES (KOBO + CONMART) ====================
-- Every price observation, exactly as submitted, plus the VAT-normalized figure everything else
-- compares. KOBO rows come from a supplier's KoboToolbox form (name, phone, GPS, VAT status);
-- WEB_SCRAPE rows are the daily Conmart warehouse listing used as a baseline index.
CREATE TABLE IF NOT EXISTS supplier_daily_prices (
  id SERIAL PRIMARY KEY,
  kobo_submission_id VARCHAR(100) UNIQUE,
  source_type VARCHAR(20) NOT NULL DEFAULT 'KOBO',
  supplier_name VARCHAR(255) NOT NULL,
  supplier_phone VARCHAR(50) NOT NULL,
  region_zone VARCHAR(50) NOT NULL,
  latitude DECIMAL(10,7),
  longitude DECIMAL(10,7),
  material_code VARCHAR(50) NOT NULL,
  raw_price_etb DECIMAL(12,2) NOT NULL,
  vat_status VARCHAR(20) NOT NULL,
  normalized_price_excl_vat DECIMAL(12,2) NOT NULL,
  stock_status VARCHAR(30) DEFAULT 'IN_STOCK',
  submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT supplier_daily_prices_source_type_check CHECK (source_type IN ('KOBO', 'WEB_SCRAPE'))
);

CREATE INDEX IF NOT EXISTS idx_supplier_prices_zone_material ON supplier_daily_prices(region_zone, material_code, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_supplier_prices_submitted ON supplier_daily_prices(submitted_at DESC);

-- The weighted regional benchmark. KOBO observations are doubled through generate_series so
-- percentile_cont sees each verified quote twice (PostgreSQL percentiles take no weight argument);
-- scraped listings appear once. MAD is measured around the weighted median on that same doubled
-- sample and floored at 2% of the median, so a very consistent market still has a usable band.
CREATE OR REPLACE VIEW v_regional_price_stats AS
WITH recent AS (
  SELECT id, region_zone, material_code, source_type, normalized_price_excl_vat AS price, submitted_at
    FROM supplier_daily_prices
   WHERE stock_status IN ('IN_STOCK', 'LOW_STOCK')
     AND normalized_price_excl_vat > 0
     AND submitted_at >= now() - interval '14 days'
),
weighted AS (
  SELECT r.region_zone, r.material_code, r.price, r.source_type
    FROM recent r
    CROSS JOIN LATERAL generate_series(
      1,
      CASE WHEN r.source_type = 'KOBO' THEN 2 ELSE 1 END
    ) AS w
),
medians AS (
  SELECT region_zone, material_code,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS median_price,
         min(price) AS min_price,
         max(price) AS max_price,
         count(*) FILTER (WHERE source_type = 'KOBO') AS kobo_weighted_samples,
         count(*) FILTER (WHERE source_type = 'WEB_SCRAPE') AS web_samples,
         count(*) AS weighted_sample_size
    FROM weighted
   GROUP BY region_zone, material_code
),
deviations AS (
  SELECT w.region_zone, w.material_code,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(w.price - m.median_price)) AS mad_price
    FROM weighted w
    JOIN medians m ON m.region_zone = w.region_zone AND m.material_code = w.material_code
   GROUP BY w.region_zone, w.material_code
)
SELECT m.region_zone,
       m.material_code,
       round(m.median_price::numeric, 2) AS median_price,
       round(d.mad_price::numeric, 2) AS mad_price,
       round(GREATEST(d.mad_price, m.median_price * 0.02)::numeric, 2) AS safe_mad,
       m.min_price,
       m.max_price,
       (m.kobo_weighted_samples / 2)::int AS kobo_samples,
       m.web_samples,
       m.weighted_sample_size,
       (SELECT max(submitted_at) FROM recent r
         WHERE r.region_zone = m.region_zone AND r.material_code = m.material_code) AS last_submitted_at
  FROM medians m
  JOIN deviations d ON d.region_zone = m.region_zone AND d.material_code = m.material_code;

-- One row per scrape run, so a stale or refused index is visible instead of silently missing.
CREATE TABLE IF NOT EXISTS market_sync_runs (
  id SERIAL PRIMARY KEY,
  source VARCHAR(40) NOT NULL DEFAULT 'CONMART',
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP,
  status VARCHAR(20) NOT NULL DEFAULT 'RUNNING',
  -- 'trigger' is a reserved word in PostgreSQL, hence the suffix.
  trigger_source VARCHAR(20) NOT NULL DEFAULT 'SCHEDULE',
  rows_fetched INTEGER NOT NULL DEFAULT 0,
  rows_inserted INTEGER NOT NULL DEFAULT 0,
  rows_rejected INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_market_sync_runs_started ON market_sync_runs(started_at DESC);

-- ==================== MACHINERY & FLEET ====================

-- Reference catalog: the 18 core machines with benchmark ETB rental rates and fuel burn.
-- Seeded from backend/machinery.js (machine_code is the key, so a rate change updates a row).
CREATE TABLE IF NOT EXISTS machinery_catalog (
  id SERIAL PRIMARY KEY,
  machine_code VARCHAR(60) UNIQUE NOT NULL,
  category VARCHAR(60) NOT NULL,
  name_en VARCHAR(160) NOT NULL,
  name_am VARCHAR(160),
  name_om VARCHAR(160),
  spec VARCHAR(200),
  unit VARCHAR(20) NOT NULL DEFAULT 'hour',
  hourly_rate_etb DECIMAL(12,2),
  daily_rate_etb DECIMAL(12,2),
  fuel_litres_per_hour DECIMAL(8,2) NOT NULL DEFAULT 0,
  max_trips_per_day INTEGER,
  notes TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- One row per machine per working day. fraud_flags holds the server's findings at the time of
-- entry (engine hour inflation, impossible trips, diesel siphoning) so the reason a claim was
-- stopped survives later threshold changes. Only verified rows count against the equipment budget.
CREATE TABLE IF NOT EXISTS project_machinery_logs (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  machine_code VARCHAR(60) NOT NULL,
  plate_or_serial VARCHAR(80),
  operator_name VARCHAR(160),
  work_date DATE NOT NULL,
  hours_worked DECIMAL(6,2) NOT NULL DEFAULT 0,
  trips_completed INTEGER NOT NULL DEFAULT 0,
  fuel_litres_issued DECIMAL(10,2) NOT NULL DEFAULT 0,
  rental_rate_etb DECIMAL(12,2) NOT NULL DEFAULT 0,
  total_cost_etb DECIMAL(14,2) NOT NULL DEFAULT 0,
  fuel_cost_etb DECIMAL(14,2) DEFAULT 0,
  double_shift_signed_off BOOLEAN NOT NULL DEFAULT FALSE,
  meter_photo_url TEXT,
  gps_lat DECIMAL(10,7),
  gps_lon DECIMAL(10,7),
  fraud_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  verified_at TIMESTAMP,
  logged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_machinery_logs_project_date ON project_machinery_logs(project_id, work_date DESC);

-- ==================== RATE BUILD-UP (BOM PRICING) ====================

-- One editable rate per material + unit, per project. The rate is the price of one
-- unit (ETB per m3, ETB per kg, ...), so quantity * rate gives the line amount.
CREATE TABLE IF NOT EXISTS project_material_rates (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  material_type VARCHAR(255) NOT NULL,
  unit VARCHAR(50) NOT NULL,
  rate DECIMAL(15,2),
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, material_type, unit)
);

-- ==================== 3D MODEL CACHE TABLE (NEW) ====================

-- 3D Model Cache table (NEW)
-- NOTE: this was originally named `3d_model_cache`, which is not a legal
-- PostgreSQL identifier (unquoted names cannot begin with a digit), so the whole
-- schema failed to load. Renamed to model_cache_3d; no code referenced the old name.
CREATE TABLE IF NOT EXISTS model_cache_3d (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  model_data TEXT,
  model_format VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== ORIGINAL TABLES ====================

-- Bill of Materials table
CREATE TABLE IF NOT EXISTS bom (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  components TEXT,
  total_cost DECIMAL(15,2),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Budget Forecast table
CREATE TABLE IF NOT EXISTS budget_forecast (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  materials DECIMAL(15,2),
  labor DECIMAL(15,2),
  equipment DECIMAL(15,2),
  contingency DECIMAL(15,2),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Delivery Schedule table
CREATE TABLE IF NOT EXISTS delivery_schedule (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  phase VARCHAR(100),
  week INTEGER,
  material VARCHAR(255),
  lead_time_days INTEGER,
  scheduled_delivery DATE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Project Progress table
CREATE TABLE IF NOT EXISTS project_progress (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  progress_percent DECIMAL(5,2),
  budget_spent DECIMAL(15,2),
  notes TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Fraud Detections table
CREATE TABLE IF NOT EXISTS fraud_detections (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  fraud_score DECIMAL(5,2),
  recommendation VARCHAR(50),
  details TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Deliveries table
CREATE TABLE IF NOT EXISTS deliveries (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  material VARCHAR(255),
  quantity DECIMAL(10,2),
  delivery_date DATE,
  status VARCHAR(50),
  client_uuid VARCHAR(64),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Workers table
CREATE TABLE IF NOT EXISTS workers (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  name VARCHAR(255),
  role VARCHAR(100),
  hire_date DATE,
  client_uuid VARCHAR(64),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Safety Incidents table
CREATE TABLE IF NOT EXISTS safety_incidents (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  description TEXT,
  incident_date DATE,
  severity VARCHAR(50),
  client_uuid VARCHAR(64),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Activity Logs table
CREATE TABLE IF NOT EXISTS activity_logs (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  user_id INTEGER REFERENCES users(id),
  action VARCHAR(255),
  details TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- ==================== INDEXES ====================

CREATE INDEX IF NOT EXISTS idx_projects_user_id ON projects(user_id);
CREATE INDEX IF NOT EXISTS idx_bim_models_project_id ON bim_models(project_id);
CREATE INDEX IF NOT EXISTS idx_bim_components_project_id ON bim_components(project_id);
CREATE INDEX IF NOT EXISTS idx_surveying_project_id ON surveying_control_points(project_id);
CREATE INDEX IF NOT EXISTS idx_earthworks_project_id ON earthworks_calculations(project_id);
CREATE INDEX IF NOT EXISTS idx_materials_custom_project_id ON materials_custom(project_id);
CREATE INDEX IF NOT EXISTS idx_rates_project_id ON project_material_rates(project_id);
CREATE INDEX IF NOT EXISTS idx_fraud_project_id ON fraud_detections(project_id);
CREATE INDEX IF NOT EXISTS idx_progress_project_id ON project_progress(project_id);

-- ==================== GIS & GEOSPATIAL INTELLIGENCE ====================
-- Geographic data is stored as GeoJSON in JSONB. PostGIS is deliberately not required:
-- it is GPL-2.0 server-side software, and the existing schema has no geometry columns, so
-- the module keeps geometry portable (exportable as GeoJSON) instead.

CREATE TABLE IF NOT EXISTS gis_datasets (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  name VARCHAR(200) NOT NULL,
  source VARCHAR(120) NOT NULL,
  source_query JSONB,
  licence VARCHAR(120),
  attribution TEXT,
  crs VARCHAR(40) NOT NULL DEFAULT 'EPSG:4326',
  geometry_type VARCHAR(60),
  feature_count INTEGER,
  bbox JSONB,
  geojson JSONB NOT NULL,
  processing_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gis_alignment_points (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  control_point_id INTEGER NOT NULL REFERENCES surveying_control_points(id) ON DELETE CASCADE,
  model_east DOUBLE PRECISION NOT NULL,
  model_north DOUBLE PRECISION NOT NULL,
  model_up DOUBLE PRECISION,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, control_point_id)
);

CREATE INDEX IF NOT EXISTS idx_gis_alignment_points_project ON gis_alignment_points(project_id);

CREATE TABLE IF NOT EXISTS gis_georeferencing (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  crs VARCHAR(40),
  vertical_datum VARCHAR(80),
  anchor_lat NUMERIC(10,8),
  anchor_lon NUMERIC(11,8),
  anchor_elevation NUMERIC(12,3),
  model_origin_east NUMERIC(15,4),
  model_origin_north NUMERIC(15,4),
  model_origin_up NUMERIC(12,4),
  rotation_deg NUMERIC(9,4),
  scale NUMERIC(12,8),
  z_offset NUMERIC(12,4),
  notes TEXT,
  verified_by VARCHAR(160),
  north_reference VARCHAR(8) DEFAULT 'grid',
  convergence_deg NUMERIC(9,6),
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Cached Overpass/Nominatim responses: the public APIs are shared resources.
CREATE TABLE IF NOT EXISTS gis_osm_cache (
  query_hash VARCHAR(64) PRIMARY KEY,
  payload JSONB NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS gis_saved_queries (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  categories JSONB NOT NULL,
  bbox JSONB NOT NULL,
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gis_datasets_project ON gis_datasets(project_id);
CREATE INDEX IF NOT EXISTS idx_gis_saved_queries_project ON gis_saved_queries(project_id);
-- ==================== DEM / TERRAIN SURVEYS ====================
-- Metadata only. The GeoTIFF itself lives on the uploads volume; no raster bytes in JSONB.
CREATE TABLE IF NOT EXISTS terrain_surveys (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  original_name VARCHAR(255) NOT NULL,
  storage_key VARCHAR(512) NOT NULL,
  preview_key VARCHAR(512),
  file_bytes BIGINT,
  sha256 VARCHAR(64),
  crs VARCHAR(40),
  epsg INTEGER,
  vertical_datum VARCHAR(80),
  width INTEGER,
  height INTEGER,
  pixel_size_x NUMERIC(18,10),
  pixel_size_y NUMERIC(18,10),
  bounds JSONB,
  band_count INTEGER,
  data_type VARCHAR(40),
  no_data_value DOUBLE PRECISION,
  z_min DOUBLE PRECISION,
  z_max DOUBLE PRECISION,
  z_mean DOUBLE PRECISION,
  preview_width INTEGER,
  preview_height INTEGER,
  status VARCHAR(20) NOT NULL DEFAULT 'processing',
  error_message TEXT,
  source VARCHAR(120),
  licence VARCHAR(120),
  attribution TEXT,
  processing_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_terrain_project ON terrain_surveys(project_id);

-- Saved GIS workspaces (map views) and their ordered layer stacks. Additive: no changes to other modules.
CREATE TABLE IF NOT EXISTS gis_projects (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  description TEXT,
  working_crs VARCHAR(40) NOT NULL DEFAULT 'EPSG:4326',
  vertical_datum VARCHAR(80),
  view_state JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gis_layers (
  id SERIAL PRIMARY KEY,
  gis_project_id INTEGER NOT NULL REFERENCES gis_projects(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  kind VARCHAR(24) NOT NULL,
  dataset_id INTEGER REFERENCES gis_datasets(id) ON DELETE SET NULL,
  terrain_id INTEGER REFERENCES terrain_surveys(id) ON DELETE SET NULL,
  source_ref JSONB,
  style JSONB NOT NULL DEFAULT '{}'::jsonb,
  opacity NUMERIC(4,3) NOT NULL DEFAULT 1,
  visible BOOLEAN NOT NULL DEFAULT TRUE,
  z_index INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_gis_projects_project ON gis_projects(project_id);
CREATE INDEX IF NOT EXISTS idx_gis_layers_workspace ON gis_layers(gis_project_id, z_index);

CREATE TABLE IF NOT EXISTS gis_annotations (
  id SERIAL PRIMARY KEY,
  gis_project_id INTEGER NOT NULL REFERENCES gis_projects(id) ON DELETE CASCADE,
  text VARCHAR(240) NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  color VARCHAR(16) NOT NULL DEFAULT '#b54708',
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_gis_annotations_workspace ON gis_annotations(gis_project_id);

CREATE INDEX IF NOT EXISTS idx_gis_cache_expiry ON gis_osm_cache(expires_at);


-- ==================== SEED DATA: ETHIOPIAN MATERIALS ====================

INSERT INTO materials_ethiopian_standards (material_type, category, unit, standard_quantity, cost, notes) VALUES
-- Foundation Materials
('Cement (Type I OPC)', 'Foundation', 'Kg', 300, 1500, 'Per m³ concrete'),
('Sand (Foundation Grade)', 'Foundation', 'M³', 0.5, 250, 'Per m³ concrete'),
('Gravel (Coarse Aggregate)', 'Foundation', 'M³', 0.7, 300, 'Per m³ concrete'),
('Rebar Steel (Y12)', 'Foundation', 'Kg', 50, 100, 'Per m³ concrete'),
('Blinding Concrete (100mm)', 'Foundation', 'M³', 0.1, 1200, 'Foundation preparation'),
('PCC Base Course', 'Foundation', 'Kg', 200, 150, 'Foundation base'),
('Form Work Lumber', 'Foundation', 'M³', 0.15, 5000, 'Temporary support'),

-- Structural Materials
('Cement for Structure', 'Structural', 'Bags', 8, 500, 'Per m³ (1 bag = 50kg)'),
('M Sand (Concrete)', 'Structural', 'M³', 0.43, 300, 'Per m³ concrete'),
('Coarse Aggregate (20mm)', 'Structural', 'M³', 0.67, 350, 'Per m³ concrete'),
('Structural Steel Beams', 'Structural', 'Kg', 50, 100, 'Per m² floor area'),
('Column Rebar (Y16)', 'Structural', 'Kg', 30, 100, 'Per m³ concrete'),
('Beam Rebar (Y12)', 'Structural', 'Kg', 20, 100, 'Per m³ concrete'),
('Slab Rebar (Y10)', 'Structural', 'Kg', 8, 100, 'Per m² slab'),
('Steel Reinforcement Mesh', 'Structural', 'Kg', 5, 100, 'Per m² slab'),

-- Masonry Materials
('Burnt Clay Bricks', 'Masonry', 'Units', 400, 0.5, 'Per m² wall (225×115×75mm)'),
('Cement Mortar', 'Masonry', 'M³', 0.1, 2000, 'Per m² brickwork'),
('Sand for Mortar', 'Masonry', 'M³', 0.08, 200, 'Per m² brickwork'),
('CMU Blocks (400×200×200)', 'Masonry', 'Units', 12, 30, 'Per m² wall'),
('Plaster Sand', 'Masonry', 'M³', 0.03, 250, 'Per m² wall'),
('Plaster Cement', 'Masonry', 'Kg', 20, 1500, 'Per m² wall'),

-- MEP Materials
('Copper Pipe (DN20)', 'MEP', 'Meter', 0.6, 200, 'Water supply per m² floor'),
('PVC Pipe (50mm)', 'MEP', 'Meter', 0.4, 100, 'Sanitary drainage per m² floor'),
('Electrical Cable (2.5mm²)', 'MEP', 'Meter', 2.0, 50, 'Power wiring per m² floor'),
('Electrical Conduit (25mm)', 'MEP', 'Meter', 0.8, 60, 'Protection tubing per m² floor'),
('Distribution Board (63A)', 'MEP', 'Units', 1, 3000, 'Per 400m² floor'),
('Light Outlets', 'MEP', 'Units', 1, 500, 'Per 12-15 m² floor'),
('Power Outlets', 'MEP', 'Units', 1, 400, 'Per 15-20 m² floor'),
('Switches', 'MEP', 'Units', 1, 200, 'Per 30 m² floor'),
('Water Meter', 'MEP', 'Units', 1, 1500, 'Per building'),
('Sanitary Fixtures Set', 'MEP', 'Sets', 1, 8000, 'Per 50m² (toilet+sink)'),

-- Finish Materials
('Ceramic Tiles (Floor)', 'Finishes', 'M²', 1.05, 2000, 'Floor tiles (5% waste)'),
('Ceramic Tiles (Wall)', 'Finishes', 'M²', 1.05, 1500, 'Wall tiles (5% waste)'),
('Paint (Emulsion)', 'Finishes', 'Liters', 0.1, 800, 'Per m² (2 coats)'),
('Wood Flooring (Parquet)', 'Finishes', 'M²', 1.0, 5000, 'Wooden flooring'),
('Door Frame (Wood)', 'Finishes', 'Units', 1, 3000, 'Per 30m² floor'),
('Wooden Door', 'Finishes', 'Units', 1, 4000, 'Per 25m² floor'),
('Aluminum Window Frame', 'Finishes', 'M²', 0.15, 2000, 'Per m² floor area'),
('Clear Glass', 'Finishes', 'M²', 0.15, 1500, 'For windows per m² floor'),
('Suspended Ceiling Material', 'Finishes', 'M²', 1.0, 800, 'Plaster or acoustic'),

-- Roofing Materials
('Mild Steel Roof Trusses', 'Roofing', 'Kg', 30, 100, 'Per m² roof area'),
('Corrugated GI Sheets', 'Roofing', 'M²', 1.1, 1200, 'Roofing sheets (10% overlap)'),
('Fasteners/Screws', 'Roofing', 'Kg', 0.5, 500, 'Per m² roofing'),
('Ridge Caps', 'Roofing', 'Meter', 0.3, 300, 'Per m² roof area'),
('Concrete Roofing Tiles', 'Roofing', 'Units', 7, 200, 'Per m² if tile roof'),
('Bituminous Waterproofing', 'Roofing', 'M²', 1.1, 600, 'For flat roofs'),

-- Safety Materials
('Fire Extinguisher (ABC)', 'Safety', 'Units', 1, 1500, 'Per 1,000m² building'),
('Emergency Exit Signage', 'Safety', 'Units', 2, 500, 'Per floor'),
('Steel Handrails', 'Safety', 'Meter', 1, 2000, 'Per 3 meters stairs'),
('Safety Paint (Yellow)', 'Safety', 'Liters', 0.05, 800, 'Hazard markings per 100m²'),
('Safety Sand Bins', 'Safety', 'Units', 2, 800, 'Per floor (safety equipment')
ON CONFLICT DO NOTHING;

-- ==================== VIEWS ====================

CREATE OR REPLACE VIEW project_summary AS
SELECT 
  p.id,
  p.name,
  p.budget,
  COUNT(DISTINCT bd.id) as bim_models,
  COUNT(DISTINCT fd.id) as fraud_alerts,
  COUNT(DISTINCT wp.id) as progress_updates
FROM projects p
LEFT JOIN bim_models bd ON p.id = bd.project_id
LEFT JOIN fraud_detections fd ON p.id = fd.project_id
LEFT JOIN project_progress wp ON p.id = wp.project_id
GROUP BY p.id, p.name, p.budget;

CREATE OR REPLACE VIEW fraud_alert_summary AS
SELECT 
  project_id,
  COUNT(*) as total_alerts,
  COUNT(CASE WHEN recommendation = 'BLOCK_PAYMENT' THEN 1 END) as blocked_payments,
  AVG(fraud_score) as avg_fraud_score
FROM fraud_detections
GROUP BY project_id;

-- ==================== FUNCTION ====================

CREATE OR REPLACE FUNCTION calculate_project_variance()
RETURNS TABLE (
  project_id INTEGER,
  variance_percent DECIMAL,
  status VARCHAR
) AS $$
BEGIN
  RETURN QUERY
  SELECT 
    p.id,
    ROUND((ABS(bf.materials - COALESCE(SUM(pp.budget_spent), 0)) / bf.materials) * 100, 2) as variance,
    CASE 
      WHEN ABS(bf.materials - COALESCE(SUM(pp.budget_spent), 0)) / bf.materials < 0.05 THEN 'On Budget'
      WHEN ABS(bf.materials - COALESCE(SUM(pp.budget_spent), 0)) / bf.materials < 0.15 THEN 'Minor Variance'
      ELSE 'Major Variance'
    END as status
  FROM projects p
  LEFT JOIN budget_forecast bf ON p.id = bf.project_id
  LEFT JOIN project_progress pp ON p.id = pp.project_id
  GROUP BY p.id, bf.materials;
END;
$$ LANGUAGE plpgsql;

-- ==================== PAYMENT CERTIFICATES ====================
-- Contract terms, variations, the rated contract BOQ, period measurements, certificates and their
-- line snapshots, and receipts. Copied from database/migrations/2026-12-04-payment-certificates.sql
-- so a fresh install has them: keep the two in step. On an existing database run the migrations
-- instead, in filename order (each is idempotent and runs in one transaction):
--
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-04-payment-certificates.sql
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-05-certificate-rejected-reason.sql
--   psql "$DATABASE_URL" -1 -f database/migrations/2026-12-05-measurement-claim-index.sql
--
-- The last two add payment_certificates.rejected_reason (rejecting fails without it) and drop the
-- measurement-claim index that made certificate recalculation fail. A database that has run only
-- the first file is missing both.

CREATE TABLE IF NOT EXISTS project_contract_terms (
  id                        SERIAL PRIMARY KEY,
  project_id                INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  currency                  VARCHAR(8)    NOT NULL DEFAULT 'ETB',
  contract_sum              DECIMAL(18,2) NOT NULL DEFAULT 0,
  retention_percent         DECIMAL(6,3)  NOT NULL DEFAULT 5,
  retention_cap_amount      DECIMAL(18,2),
  advance_amount            DECIMAL(18,2) NOT NULL DEFAULT 0,
  advance_recovery_percent  DECIMAL(6,3)  NOT NULL DEFAULT 0,
  vat_percent               DECIMAL(6,3)  NOT NULL DEFAULT 15,
  vat_on_gross              BOOLEAN       NOT NULL DEFAULT TRUE,
  withholding_percent       DECIMAL(6,3)  NOT NULL DEFAULT 2,
  updated_at                TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by                INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS boq_variations (
  id              SERIAL PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ref             VARCHAR(40)  NOT NULL,
  title           VARCHAR(200) NOT NULL,
  description     TEXT,
  status          VARCHAR(16)  NOT NULL DEFAULT 'draft',
  amount_etb      DECIMAL(18,2),
  approved_at     TIMESTAMP,
  approved_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rejected_reason TEXT,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, ref)
);

CREATE TABLE IF NOT EXISTS boq_items (
  id              SERIAL PRIMARY KEY,
  project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  variation_id    INTEGER REFERENCES boq_variations(id) ON DELETE RESTRICT,
  item_no         VARCHAR(40)  NOT NULL,
  section         VARCHAR(120),
  description     TEXT         NOT NULL,
  unit            VARCHAR(24)  NOT NULL,
  contract_qty    DECIMAL(14,3) NOT NULL,
  rate            DECIMAL(18,2) NOT NULL,
  contract_amount DECIMAL(18,2) GENERATED ALWAYS AS (ROUND(contract_qty * rate, 2)) STORED,
  status          VARCHAR(16)  NOT NULL DEFAULT 'active',
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (project_id, item_no),
  CHECK (contract_qty >= 0),
  CHECK (rate >= 0)
);
CREATE INDEX IF NOT EXISTS boq_items_project_idx ON boq_items (project_id, section, item_no);

CREATE TABLE IF NOT EXISTS payment_certificates (
  id                       SERIAL PRIMARY KEY,
  project_id               INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  certificate_no           INTEGER NOT NULL,
  kind                     VARCHAR(24) NOT NULL DEFAULT 'interim',
  period_start             DATE NOT NULL,
  period_end               DATE NOT NULL,
  status                   VARCHAR(16) NOT NULL DEFAULT 'draft',
  retention_percent        DECIMAL(6,3)  NOT NULL,
  retention_cap_amount     DECIMAL(18,2),
  advance_recovery_percent DECIMAL(6,3)  NOT NULL,
  vat_percent              DECIMAL(6,3)  NOT NULL,
  withholding_percent      DECIMAL(6,3)  NOT NULL,
  gross_amount             DECIMAL(18,2) NOT NULL DEFAULT 0,
  retention_amount         DECIMAL(18,2) NOT NULL DEFAULT 0,
  advance_recovered        DECIMAL(18,2) NOT NULL DEFAULT 0,
  vat_amount               DECIMAL(18,2) NOT NULL DEFAULT 0,
  withholding_amount       DECIMAL(18,2) NOT NULL DEFAULT 0,
  other_deductions         DECIMAL(18,2) NOT NULL DEFAULT 0,
  net_payable              DECIMAL(18,2) NOT NULL DEFAULT 0,
  cumulative_gross         DECIMAL(18,2) NOT NULL DEFAULT 0,
  notes                    TEXT,
  -- Set when a submitted certificate is rejected; it is what the surveyor reads before redrafting.
  rejected_reason          TEXT,
  created_by               INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at               TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  submitted_at             TIMESTAMP,
  approved_by              INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approved_at              TIMESTAMP,
  paid_at                  TIMESTAMP,
  locked_at                TIMESTAMP,
  UNIQUE (project_id, certificate_no),
  CHECK (period_end >= period_start),
  CHECK (status <> 'approved' OR approved_at IS NOT NULL),
  CHECK (status <> 'paid' OR paid_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS payment_certificates_project_idx
  ON payment_certificates (project_id, period_end DESC);

CREATE TABLE IF NOT EXISTS payment_certificate_lines (
  id                 SERIAL PRIMARY KEY,
  certificate_id     INTEGER NOT NULL REFERENCES payment_certificates(id) ON DELETE CASCADE,
  boq_item_id        INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE RESTRICT,
  item_no            VARCHAR(40) NOT NULL,
  description        TEXT NOT NULL,
  unit               VARCHAR(24) NOT NULL,
  rate               DECIMAL(18,2) NOT NULL,
  contract_qty       DECIMAL(14,3) NOT NULL,
  previous_qty       DECIMAL(14,3) NOT NULL,
  period_qty         DECIMAL(14,3) NOT NULL,
  cumulative_qty     DECIMAL(14,3) NOT NULL,
  previous_amount    DECIMAL(18,2) NOT NULL,
  amount_this_period DECIMAL(18,2) NOT NULL,
  cumulative_amount  DECIMAL(18,2) NOT NULL,
  position           INTEGER NOT NULL DEFAULT 0,
  UNIQUE (certificate_id, boq_item_id)
);
CREATE INDEX IF NOT EXISTS payment_certificate_lines_cert_idx
  ON payment_certificate_lines (certificate_id, position);

CREATE TABLE IF NOT EXISTS boq_measurements (
  id             SERIAL PRIMARY KEY,
  boq_item_id    INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE CASCADE,
  project_id     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  period_start   DATE NOT NULL,
  period_end     DATE NOT NULL,
  qty            DECIMAL(14,3) NOT NULL,
  note           TEXT,
  evidence_url   TEXT,
  source         VARCHAR(24) NOT NULL DEFAULT 'manual',
  measured_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  measured_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  certificate_id INTEGER REFERENCES payment_certificates(id) ON DELETE SET NULL,
  CHECK (period_end >= period_start)
);
CREATE INDEX IF NOT EXISTS boq_measurements_item_idx
  ON boq_measurements (boq_item_id, period_end);
-- No unique index on (boq_item_id, period_end). Two measurements of the same line in the same
-- period are normal, and a draft claims every unclaimed measurement in its period, so that index
-- made recalculation fail. A row has one certificate_id (claimed once) and certificates may not
-- cover overlapping periods, which is what actually prevents certifying a quantity twice.
-- See database/migrations/2026-12-05-measurement-claim-index.sql.

CREATE TABLE IF NOT EXISTS certificate_payments (
  id             SERIAL PRIMARY KEY,
  certificate_id INTEGER NOT NULL REFERENCES payment_certificates(id) ON DELETE CASCADE,
  amount         DECIMAL(18,2) NOT NULL CHECK (amount > 0),
  paid_on        DATE NOT NULL,
  reference      VARCHAR(120),
  recorded_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS certificate_payments_cert_idx ON certificate_payments (certificate_id, paid_on);

-- Controlled Document & Correspondence Register. One table covers controlled drawings and
-- contract documents as well as formal correspondence (RFIs, site instructions, variation
-- notices, transmittals). See database/migrations/2026-12-18-document-register.sql.
CREATE TABLE IF NOT EXISTS project_documents (
  id                   SERIAL PRIMARY KEY,
  project_id           INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind                 VARCHAR(20) NOT NULL DEFAULT 'document',
  discipline           VARCHAR(40) NOT NULL,
  doc_code             VARCHAR(60) NOT NULL,
  title                VARCHAR(300) NOT NULL,
  revision             VARCHAR(40),
  issue_date           DATE,
  author_company       VARCHAR(200),
  approval_status      VARCHAR(30) NOT NULL DEFAULT 'draft',
  description          TEXT,
  correspondence_type  VARCHAR(30),
  sender               VARCHAR(200),
  recipient            VARCHAR(200),
  due_date             DATE,
  response_status      VARCHAR(30),
  linked_reference     VARCHAR(120),
  external_link        TEXT,
  file_key             TEXT,
  file_name            VARCHAR(255),
  file_mime            VARCHAR(150),
  file_size            BIGINT,
  uploaded_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at           TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CHECK (kind IN ('document', 'correspondence'))
);
CREATE INDEX IF NOT EXISTS project_documents_project_idx
  ON project_documents (project_id, issue_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS project_documents_kind_idx
  ON project_documents (project_id, kind, issue_date DESC);
CREATE INDEX IF NOT EXISTS project_documents_due_idx
  ON project_documents (project_id, kind, due_date)
  WHERE kind = 'correspondence';

-- One row per issue of a controlled document (Rev 0, Rev 1, IFC...), kept over time.
CREATE TABLE IF NOT EXISTS project_document_revisions (
  id                 SERIAL PRIMARY KEY,
  project_id         INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id        INTEGER NOT NULL REFERENCES project_documents(id) ON DELETE CASCADE,
  revision           VARCHAR(40) NOT NULL,
  issue_date         DATE,
  approval_status    VARCHAR(30) NOT NULL DEFAULT 'draft',
  author_company     VARCHAR(200),
  description        TEXT,
  external_link      TEXT,
  file_key           TEXT,
  file_name          VARCHAR(255),
  file_mime          VARCHAR(150),
  file_size          BIGINT,
  recorded_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS project_document_revisions_doc_idx
  ON project_document_revisions (document_id, issue_date ASC NULLS LAST, id ASC);
CREATE INDEX IF NOT EXISTS project_document_revisions_project_idx
  ON project_document_revisions (project_id);

-- ---------- Earthwork calculation records (see migrations/2026-12-22-earthwork-calculations.sql)
CREATE TABLE IF NOT EXISTS project_earthwork_settings (
  project_id              INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  variance_threshold_pct  NUMERIC(6,3)  NOT NULL DEFAULT 5.0 CHECK (variance_threshold_pct >= 0),
  min_variance_m3         NUMERIC(14,3) NOT NULL DEFAULT 0   CHECK (min_variance_m3 >= 0),
  explanation_min_chars   INTEGER       NOT NULL DEFAULT 10  CHECK (explanation_min_chars >= 0),
  updated_at              TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by              INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS earthwork_calculations (
  id                     SERIAL PRIMARY KEY,
  project_id             INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  lineage_id             UUID NOT NULL,
  version_no             INTEGER NOT NULL CHECK (version_no >= 1),
  supersedes_id          INTEGER REFERENCES earthwork_calculations(id) ON DELETE SET NULL,
  reason                 TEXT,
  terrain_survey_id      INTEGER REFERENCES terrain_surveys(id) ON DELETE SET NULL,
  survey_name            VARCHAR(255),
  survey_sha256          VARCHAR(64),
  survey_epsg            INTEGER,
  survey_crs             VARCHAR(40),
  survey_vertical_datum  VARCHAR(80),
  survey_bounds          JSONB,
  baseline_survey_id     INTEGER REFERENCES terrain_surveys(id) ON DELETE SET NULL,
  baseline_name          VARCHAR(255),
  baseline_sha256        VARCHAR(64),
  baseline_epsg          INTEGER,
  design_mode            VARCHAR(16) NOT NULL CHECK (design_mode IN ('elevation', 'dem')),
  target_elevation       NUMERIC(14,4),
  method                 VARCHAR(40) NOT NULL DEFAULT 'grid_cell_centre_v1',
  calculator_version     VARCHAR(20) NOT NULL DEFAULT 'v1',
  crs                    VARCHAR(40) NOT NULL,
  crs_name               VARCHAR(120),
  units                  VARCHAR(16) NOT NULL DEFAULT 'm3' CHECK (units = 'm3'),
  polygon                JSONB NOT NULL,
  polygon_area_m2        NUMERIC(18,4),
  cut_volume_m3          NUMERIC(18,4) NOT NULL,
  fill_volume_m3         NUMERIC(18,4) NOT NULL,
  net_volume_m3          NUMERIC(18,4) NOT NULL,
  surface_area_m2        NUMERIC(18,4),
  cell_count             INTEGER,
  min_elevation          NUMERIC(14,4),
  max_elevation          NUMERIC(14,4),
  mean_elevation         NUMERIC(14,4),
  params                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  assumptions            TEXT NOT NULL DEFAULT '',
  inputs_fingerprint     CHAR(64) NOT NULL,
  source                 VARCHAR(24) NOT NULL DEFAULT 'api',
  created_by             INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_at              TIMESTAMPTZ,
  voided_by              INTEGER REFERENCES users(id) ON DELETE SET NULL,
  void_reason            TEXT,
  UNIQUE (lineage_id, version_no),
  CHECK (version_no = 1 OR (supersedes_id IS NOT NULL AND reason IS NOT NULL AND length(btrim(reason)) >= 3))
);
CREATE INDEX IF NOT EXISTS earthwork_calculations_project_idx ON earthwork_calculations (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS earthwork_calculations_lineage_idx ON earthwork_calculations (lineage_id, version_no);
CREATE INDEX IF NOT EXISTS earthwork_calculations_survey_idx ON earthwork_calculations (terrain_survey_id);
CREATE INDEX IF NOT EXISTS earthwork_calculations_baseline_idx ON earthwork_calculations (baseline_survey_id);
CREATE INDEX IF NOT EXISTS earthwork_calculations_fingerprint_idx ON earthwork_calculations (project_id, inputs_fingerprint);

CREATE TABLE IF NOT EXISTS earthwork_calculation_links (
  id                 SERIAL PRIMARY KEY,
  project_id         INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  calculation_id     INTEGER NOT NULL REFERENCES earthwork_calculations(id) ON DELETE RESTRICT,
  boq_item_id        INTEGER NOT NULL REFERENCES boq_items(id) ON DELETE RESTRICT,
  measurement_id     INTEGER REFERENCES boq_measurements(id) ON DELETE SET NULL,
  quantity_basis     VARCHAR(8) NOT NULL CHECK (quantity_basis IN ('cut', 'fill', 'net')),
  calculated_qty     NUMERIC(14,4) NOT NULL,
  measured_qty       NUMERIC(14,4),
  unit               VARCHAR(24) NOT NULL,
  variance_qty       NUMERIC(14,4),
  variance_pct       NUMERIC(10,4),
  threshold_pct      NUMERIC(6,3) NOT NULL,
  threshold_exceeded BOOLEAN NOT NULL DEFAULT FALSE,
  explanation        TEXT,
  status             VARCHAR(20) NOT NULL DEFAULT 'pending_measurement'
                       CHECK (status IN ('pending_measurement', 'linked', 'explained', 'reviewed', 'void')),
  created_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at        TIMESTAMPTZ,
  review_note        TEXT,
  voided_at          TIMESTAMPTZ,
  voided_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  void_reason        TEXT
);
CREATE INDEX IF NOT EXISTS earthwork_links_project_idx ON earthwork_calculation_links (project_id);
CREATE INDEX IF NOT EXISTS earthwork_links_calc_idx ON earthwork_calculation_links (calculation_id);
CREATE INDEX IF NOT EXISTS earthwork_links_measurement_idx ON earthwork_calculation_links (measurement_id);
CREATE INDEX IF NOT EXISTS earthwork_links_boq_item_idx ON earthwork_calculation_links (boq_item_id);
CREATE UNIQUE INDEX IF NOT EXISTS earthwork_links_one_active_per_measurement
  ON earthwork_calculation_links (measurement_id)
  WHERE measurement_id IS NOT NULL AND status <> 'void';

ALTER TABLE boq_measurements
  ADD COLUMN IF NOT EXISTS earthwork_calculation_id INTEGER
  REFERENCES earthwork_calculations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS boq_measurements_earthwork_calc_idx ON boq_measurements (earthwork_calculation_id);

-- ==================== END OF SCHEMA ====================
