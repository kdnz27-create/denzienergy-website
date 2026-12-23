// Formulier-verzender. Ontvangt een aanvraag met foto's, bewaart de foto's 14 dagen
// en laat Resend een mail sturen met de foto's als bijlage.
// Geheim: RESEND_API_KEY (alleen als secret in Cloudflare, nooit in deze code).
import { DurableObject } from 'cloudflare:workers';

// Per site: wie mag posten, naar wie gaat de mail, welke naam staat als afzender.
const SITES = {
  hofmans: { origins: ['https://elektricien-hofmans.com', 'https://www.elektricien-hofmans.com'], to: 'info@elektricien-hofmans.com', name: 'Elektricien Hofmans website' },
  laadlab: { origins: ['https://laadlab.com', 'https://www.laadlab.com'], to: 'info@laadlab.com', name: 'LaadLab website' },
  thuisbatterij: { origins: ['https://thuisbatterijeninstalleren.nl', 'https://www.thuisbatterijeninstalleren.nl', 'https://thuisbatterijeninstalleren.com', 'https://www.thuisbatterijeninstalleren.com'], to: 'info@laadlab.com', name: 'Thuisbatterij website' },
  denzi: { origins: ['https://denzienergy.com', 'https://www.denzienergy.com'], to: 'info@denzienergy.com', name: 'Denzi Energy website' },
};
const MAX_FILES = 10, MAX_TOTAL = 10e6, MAX_PER_IP_HOUR = 3, MAX_PER_IP_DAY = 5, KEEP_DAYS = 14, CHUNK = 1.5e6;

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const json = (body, status, origin) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors(origin) } });
const cors = origin => origin ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400', vary: 'origin' } : {};
const siteFor = origin => Object.entries(SITES).find(([, s]) => s.origins.includes(origin));
const allowedOrigin = (origin, env) => siteFor(origin) || (env.EXTRA_ORIGIN && env.EXTRA_ORIGIN.split(',').includes(origin));

export default {
  async fetch(req, env) {
    const url = new URL(req.url), origin = req.headers.get('origin') || '';
    const store = env.STORE.get(env.STORE.idFromName('fotos'));

    // Foto ophalen (Resend haalt de bijlagen hier op).
    const m = url.pathname.match(/^\/f\/([a-f0-9]{32})\/(\d{1,2})\/[^/]+$/);
    if (m && req.method === 'GET') {
      const f = await store.getFile(m[1] + '/' + m[2]);
      return f ? new Response(f.data, { headers: { 'content-type': f.type, 'cache-control': 'private, max-age=3600' } }) : new Response('Niet gevonden', { status: 404 });
    }
    if (url.pathname !== '/send') return new Response('Formulier-verzender', { status: 200 });
    const okOrigin = allowedOrigin(origin, env) ? origin : '';
    if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors(okOrigin) });
    if (req.method !== 'POST') return json({ ok: false, error: 'method' }, 405, okOrigin);
    if (!okOrigin) return json({ ok: false, error: 'origin' }, 403, '');

    let fd;
    try { fd = await req.formData(); } catch { return json({ ok: false, error: 'form' }, 400, okOrigin); }
    const siteKey = String(fd.get('_site') || ''), site = SITES[siteKey];
    if (!site || (siteFor(origin) && siteFor(origin)[0] !== siteKey)) return json({ ok: false, error: 'site' }, 400, okOrigin);
    if (fd.get('_honey')) return json({ ok: true }, 200, okOrigin); // spam: stil negeren

    const fields = [], files = [];
    for (const [k, v] of fd.entries()) {
      if (k.startsWith('_')) continue;
      if (typeof v === 'string') { if (v.trim() && fields.length < 40) fields.push([k.slice(0, 60), v.slice(0, 5000)]); }
      else if (v.size) files.push(v);
    }
    const email = (fd.get('email') || '').trim();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return json({ ok: false, error: 'email' }, 400, okOrigin);
    if (files.length > MAX_FILES || files.reduce((n, f) => n + f.size, 0) > MAX_TOTAL) return json({ ok: false, error: 'size' }, 413, okOrigin);
    for (const f of files) if (!/^image\//.test(f.type) && !/\.(jpe?g|png|heic|heif|webp)$/i.test(f.name)) return json({ ok: false, error: 'type' }, 400, okOrigin);

    const ip = req.headers.get('cf-connecting-ip') || 'x';
    if (!(await store.allow(ip, MAX_PER_IP_HOUR, MAX_PER_IP_DAY))) return json({ ok: false, error: 'limit' }, 429, okOrigin);

    const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    const base = env.PUBLIC_URL || url.origin;
    const atts = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i], ext = (f.name.match(/\.(\w{2,5})$/) || [, 'jpg'])[1].toLowerCase();
      const name = `Foto ${i + 1}.${ext}`;
      await store.putFile(id + '/' + (i + 1), await f.arrayBuffer(), f.type || 'image/jpeg', KEEP_DAYS);
      atts.push({ filename: name, path: `${base}/f/${id}/${i + 1}/${encodeURIComponent(name)}`, content_type: f.type || 'image/jpeg' });
    }

    const naam = (fd.get('Naam') || fd.get('Contactpersoon') || '').trim();
    const subject = String(fd.get('_subject') || `Nieuwe aanvraag via de website`).slice(0, 120) + (naam ? ` van ${naam}` : '');
    const rows = fields.map(([k, v]) => `<tr><th align="left" valign="top" style="padding:6px 12px 6px 0">${esc(k)}</th><td style="padding:6px 0;white-space:pre-wrap">${esc(v)}</td></tr>`).join('');
    const links = atts.map(a => `<li><a href="${esc(a.path)}">${esc(a.filename)}</a></li>`).join('');
    const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#1d1f22"><table>${rows}</table>` +
      (atts.length ? `<p style="margin-top:16px">${atts.length} foto${atts.length > 1 ? "'s" : ''} als bijlage. Ook ${KEEP_DAYS} dagen te openen via:</p><ul>${links}</ul>` : '<p>Geen foto\'s meegestuurd.</p>') +
      `<p style="color:#777;font-size:13px">Beantwoord deze mail om de klant direct te mailen.</p></div>`;

    const r = await fetch(env.RESEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: `${site.name} <formulier@${env.FROM_DOMAIN}>`, to: [site.to], reply_to: email, subject, html, attachments: atts }),
    });
    if (!r.ok) { console.log('resend', r.status, await r.text()); return json({ ok: false, error: 'mail' }, 502, okOrigin); }
    return json({ ok: true }, 200, okOrigin);
  },
};

// Bewaart foto's (in stukken van max. 1,5 MB) en telt aanvragen per IP. Ruimt zichzelf op.
export class FotoStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS chunk (k TEXT, n INTEGER, type TEXT, exp INTEGER, data BLOB, PRIMARY KEY (k, n))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS hit (ip TEXT, t INTEGER)');
  }
  async putFile(k, buf, type, days) {
    const exp = Date.now() + days * 864e5;
    for (let n = 0, o = 0; o < buf.byteLength || n === 0; n++, o += CHUNK)
      this.sql.exec('INSERT OR REPLACE INTO chunk VALUES (?,?,?,?,?)', k, n, type, exp, buf.slice(o, o + CHUNK));
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 864e5);
  }
  async getFile(k) {
    const rows = this.sql.exec('SELECT type, data FROM chunk WHERE k = ? ORDER BY n', k).toArray();
    if (!rows.length) return null;
    const parts = rows.map(r => new Uint8Array(r.data)), out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return { type: rows[0].type, data: out };
  }
  async allow(ip, perHour, perDay) {
    const now = Date.now();
    this.sql.exec('DELETE FROM hit WHERE t < ?', now - 864e5);
    const n = q => this.sql.exec('SELECT COUNT(*) AS c FROM hit WHERE ip = ? AND t >= ?', ip, q).one().c;
    if (n(now - 36e5) >= perHour || n(now - 864e5) >= perDay) return false;
    this.sql.exec('INSERT INTO hit VALUES (?, ?)', ip, now);
    return true;
  }
  async alarm() {
    this.sql.exec('DELETE FROM chunk WHERE exp < ?', Date.now());
    if (this.sql.exec('SELECT COUNT(*) AS c FROM chunk').one().c) await this.ctx.storage.setAlarm(Date.now() + 864e5);
  }
}
