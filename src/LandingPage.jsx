import { useState } from 'react';
import './LandingPage.css';

const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'am', label: 'አማርኛ' },
  { code: 'om', label: 'Afaan Oromoo' },
  { code: 'ti', label: 'ትግርኛ' },
  { code: 'so', label: 'Soomaali' },
];

const SYNC_BASE =
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SYNC_URL) ||
  'https://sitetrackerpro-sync-lyfqfv-preview.freebuff.site';

export default function LandingPage() {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('stp_theme') || 'dark'; } catch { return 'dark'; }
  });
  const [lang, setLang] = useState(() => {
    try { return localStorage.getItem('stp_lang') || 'en'; } catch { return 'en'; }
  });
  const [form, setForm] = useState({
    name: '',
    company: '',
    role: 'Contractor',
    contact: '',
    location: '',
  });
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try { localStorage.setItem('stp_theme', next); } catch {}
  };

  const changeLang = (e) => {
    const v = e.target.value;
    setLang(v);
    try { localStorage.setItem('stp_lang', v); } catch {}
    document.documentElement.lang = v;
  };

  const scrollToForm = () => {
    const el = document.getElementById('pilot-form');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const submit = async (e) => {
    e.preventDefault();
    setStatus('sending');
    setError('');
    try {
      const res = await fetch(`${SYNC_BASE}/api/public/pilot-inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        let msg = `Request failed (${res.status})`;
        try { const d = await res.json(); if (d && d.error) msg = d.error; } catch {}
        throw new Error(msg);
      }
      setStatus('ok');
      setForm({ name: '', company: '', role: 'Contractor', contact: '', location: '' });
    } catch (err) {
      setStatus('error');
      setError(err && err.message ? err.message : 'Could not send request.');
    }
  };

  const update = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  return (
    <div className={`landing theme-${theme}`}>
      <header className="landing-nav">
        <div className="landing-brand">
          <span className="landing-mark" aria-hidden="true" />
          <div className="landing-brand-text">
            <strong>SiteTrackerPro</strong>
            <span>Engineering Platform</span>
          </div>
        </div>
        <div className="landing-nav-actions">
          <select
            className="landing-lang"
            value={lang}
            onChange={changeLang}
            aria-label="Language"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
          <button className="landing-theme" onClick={toggleTheme} aria-label="Toggle theme">
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          <a className="landing-btn landing-btn-ghost" href="/login">
            Sign In
          </a>
          <button className="landing-btn landing-btn-primary" onClick={scrollToForm}>
            Request 60-Day Pilot
          </button>
        </div>
      </header>

      <main className="landing-main">
        <section className="landing-hero">
          <span className="landing-eyebrow">BUILT FOR ETHIOPIAN INFRASTRUCTURE &amp; HIGH-RISE DELIVERY</span>
          <h1>Geospatial Truth, 4D BIM &amp; Audit-Proof Payment Control</h1>
          <p className="landing-sub">
            Unify UTM 37N surveying, 3D/4D structural models, priced BOQs (ETB), and Interim Payment
            Certificates (IPCs) in one verifiable platform.
          </p>
          <div className="landing-hero-cta">
            <button className="landing-btn landing-btn-primary landing-btn-lg" onClick={scrollToForm}>
              Request a 60-Day Site Pilot
            </button>
            <a className="landing-btn landing-btn-ghost landing-btn-lg" href="/login">
              Sign In to Workspace
            </a>
          </div>
        </section>

        <section className="landing-section">
          <h2>4 Core Credibility Pillars</h2>
          <div className="landing-grid landing-grid-4">
            <article className="landing-card">
              <h3>Survey-Grade Ground Truth</h3>
              <p>Native EPSG:32637 / 32638 coordinates, 30m Addis Ababa DEM baseline, and Cut/Fill earthwork volumes.</p>
            </article>
            <article className="landing-card">
              <h3>3D BIM &amp; 4D Pour Traceability</h3>
              <p>IFC/GLB/DXF structural viewing with floor-by-floor 4D progress and SHA-256 geotagged batch evidence.</p>
            </article>
            <article className="landing-card">
              <h3>Zero-Leakage Payment Assurance</h3>
              <p>Measurement-locked IPCs (HTTP 409 gate), live Ethiopian market price checks, and printable official IPC packets.</p>
            </article>
            <article className="landing-card">
              <h3>MoR &amp; Fayda Compliance</h3>
              <p>Automated 15% VAT, 2% withholding tax, supplier TIN/fiscal receipt checks, Fayda ID sign-off, and Peachtree export.</p>
            </article>
          </div>
        </section>

        <section className="landing-section">
          <h2>Tailored Solutions by Stakeholder</h2>
          <div className="landing-grid landing-grid-3">
            <article className="landing-card">
              <h3>Developers &amp; Project Owners</h3>
              <p>Prevent overbilling, track S-curves &amp; delayed tasks.</p>
            </article>
            <article className="landing-card">
              <h3>Contractors &amp; Consultants</h3>
              <p>Automated BIM-to-BOQ takeoffs, offline field capture, one-click Daily/Weekly/Monthly PDFs.</p>
            </article>
            <article className="landing-card">
              <h3>Material &amp; Tech Suppliers</h3>
              <p>Element-level 3D pour mapping &amp; SHA-256 batch proof to protect product warranties.</p>
            </article>
          </div>
        </section>

        <section className="landing-section landing-pilot" id="pilot-form">
          <h2>Request a 60-Day Pilot / Partnership</h2>
          <form className="landing-form" onSubmit={submit}>
            <label className="landing-field">
              <span>Name</span>
              <input type="text" value={form.name} onChange={update('name')} required />
            </label>
            <label className="landing-field">
              <span>Company / Organization</span>
              <input type="text" value={form.company} onChange={update('company')} required />
            </label>
            <label className="landing-field">
              <span>Role</span>
              <select value={form.role} onChange={update('role')}>
                <option>Contractor</option>
                <option>Developer</option>
                <option>Consultant</option>
                <option>Material Supplier</option>
              </select>
            </label>
            <label className="landing-field">
              <span>Phone / Email</span>
              <input type="text" value={form.contact} onChange={update('contact')} required />
            </label>
            <label className="landing-field">
              <span>Project Location</span>
              <input type="text" value={form.location} onChange={update('location')} required />
            </label>
            <button className="landing-btn landing-btn-primary" type="submit" disabled={status === 'sending'}>
              {status === 'sending' ? 'Sending…' : 'Submit Inquiry'}
            </button>
            {status === 'ok' && <p className="landing-ok">Inquiry received. We will contact you shortly.</p>}
            {status === 'error' && <p className="landing-err">{error}</p>}
          </form>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-footer-col">
          <strong>SiteTrackerPro</strong>
          <p>Addis Ababa, Ethiopia</p>
          <p>Contact: +251 90 000 0000 · hello@sitetrackerpro.com</p>
        </div>
        <div className="landing-footer-links">
          <a href="/login">Sign In</a>
          <a href="#pilot-form">Demo Walkthrough</a>
        </div>
      </footer>
    </div>
  );
}
