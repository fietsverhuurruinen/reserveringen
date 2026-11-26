/* KL Rentals – Cloudflare Worker
   Database en login: Supabase. Deze Worker is de enige die met de geheime Supabase-sleutel praat.
   - GET  /api/config         publieke Supabase-gegevens voor de beheerpagina (login)
   - GET  /api/availability   beschikbaarheid per dag
   - POST /api/bookings       nieuwe reservering van de website (+ pushmelding via ntfy + e-mail aan klant)
   - /api/admin/*             beheer; vereist een Supabase-login met een e-mailadres uit ADMIN_EMAILS
   Alles wat geen /api is, komt uit public/ (statische bestanden).
   Dagelijkse cron: contactgegevens wissen 14 dagen na de huurdag (AVG). */

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });

const cfg = env => ({
  prijs: +(env.PRIJS || 35),
  helmPrijs: +(env.HELM_PRIJS || 5),
  fietsen: +(env.FIETSEN || 6),
  helmen: +(env.HELMEN || 2),
  ophalen: env.OPHALEN || '08:00',
  terug: env.TERUG || '20:00',
});

/* ---------- datums (als 'YYYY-MM-DD'-strings) ---------- */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const toUTC = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUTC = t => new Date(t).toISOString().slice(0, 10);
const addD = (s, n) => fromUTC(toUTC(s) + n * 864e5);
const nDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 864e5) + 1;
const validDate = s => DATE_RE.test(s || '') && fromUTC(toUTC(s)) === s;
const todayNL = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date());
const LOC = { nl: 'nl-NL', en: 'en-GB', de: 'de-DE' };
const fdate = (s, l = 'nl') =>
  new Date(toUTC(s)).toLocaleDateString(LOC[l] || 'nl-NL', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const eur = n => new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' }).format(n || 0);

/* ---------- Supabase ---------- */
async function sb(env, path, { method = 'GET', body, prefer } = {}) {
  const key = env.SUPABASE_SECRET_KEY;
  const headers = { apikey: key, 'content-type': 'application/json' };
  if (key && key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`; // oude service_role-sleutel
  if (prefer) headers.prefer = prefer;
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) { const e = new Error(`Supabase ${r.status}: ${typeof data === 'object' ? data?.message : data}`); e.data = data; e.status = r.status; throw e; }
  return data;
}

/* Gebruik per dag tussen from en to (inclusief). */
async function usage(env, from, to) {
  const rows = await sb(env, `bookings?select=start,eind,fietsen,helmen&status=eq.bevestigd&start=lte.${to}&eind=gte.${from}`);
  const days = {};
  for (const r of rows) {
    const a = r.start > from ? r.start : from, b = r.eind < to ? r.eind : to;
    for (let d = a; d <= b; d = addD(d, 1)) {
      const u = days[d] || (days[d] = { f: 0, h: 0 });
      u.f += r.fietsen; u.h += r.helmen;
    }
  }
  return days;
}

async function capacityProblem(env, b) {
  const c = cfg(env), days = await usage(env, b.start, b.eind);
  for (let d = b.start; d <= b.eind; d = addD(d, 1)) {
    const u = days[d] || { f: 0, h: 0 };
    if (u.f + b.fietsen > c.fietsen || u.h + b.helmen > c.helmen)
      return { dag: d, fietsenVrij: Math.max(0, c.fietsen - u.f), helmenVrij: Math.max(0, c.helmen - u.h) };
  }
  return null;
}

/* Opslaan via een databasefunctie die eerst (met een slot) controleert of het nog past.
   Geeft het reserveringsnummer terug, of null als het intussen vol is. */
async function insertBooking(env, b) {
  const c = cfg(env);
  try {
    return await sb(env, 'rpc/maak_reservering', { method: 'POST', body: { p: b, max_fietsen: c.fietsen, max_helmen: c.helmen } });
  } catch (e) {
    if (String(e.data?.message || '').startsWith('VOL')) return null;
    throw e;
  }
}

/* ---------- invoer controleren ---------- */
const str = (v, max) => String(v ?? '').trim().slice(0, max);
function parseBooking(body, env, { admin = false } = {}) {
  const c = cfg(env), today = todayNL();
  const b = {
    start: str(body.start, 10), eind: str(body.end ?? body.eind, 10),
    fietsen: Number(body.fietsen), helmen: Number(body.helmen || 0),
    naam: str(body.naam, 100), email: str(body.email, 200), tel: str(body.tel, 30),
    kamer: str(body.kamer, 10), opm: str(body.opm, 500),
    lang: ['nl', 'en', 'de'].includes(body.lang) ? body.lang : 'nl',
    bron: admin ? 'beheer' : 'web',
  };
  if (!validDate(b.start) || !validDate(b.eind) || b.eind < b.start) return { error: 'e_dates' };
  if (!admin && b.start < today) return { error: 'e_past' };
  if (!admin && b.start > addD(today, 400)) return { error: 'e_dates' };
  if (nDays(b.start, b.eind) > (admin ? 60 : 14)) return { error: 'e_long' };
  if (!Number.isInteger(b.fietsen) || b.fietsen < 1 || b.fietsen > c.fietsen) return { error: 'e_dates' };
  if (!Number.isInteger(b.helmen) || b.helmen < 0 || b.helmen > c.helmen) return { error: 'e_dates' };
  if (!b.naam) return { error: 'e_fields' };
  if (!admin) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email) || b.tel.replace(/\D/g, '').length < 6) return { error: 'e_fields' };
    if (body.akkoord !== true) return { error: 'e_agree' };
  }
  const std = nDays(b.start, b.eind) * (b.fietsen * c.prijs + b.helmen * c.helmPrijs);
  b.prijs = admin && body.prijs !== '' && body.prijs != null && !isNaN(+body.prijs) ? +body.prijs : std;
  return { booking: b };
}

/* ---------- meldingen ---------- */
/* Bewust zonder naam, telefoon of e-mail: dit bericht loopt via CallMeBot (geen verwerkersovereenkomst).
   De klantgegevens staan in Beheer. */
function waText(b, id, site) {
  return `🚲 Nieuwe reservering ${id}
${fdate(b.start)}${b.eind !== b.start ? ' t/m ' + fdate(b.eind) : ''} · ${b.fietsen} fiets${b.fietsen > 1 ? 'en' : ''} · ${b.helmen} helm${b.helmen === 1 ? '' : 'en'} · ${eur(b.prijs)}${b.kamer ? '\nHotelgast: kamer ' + b.kamer : ''}
Beheer: ${site}/beheer/`;
}

/* Pushmelding via ntfy (gratis app). NTFY_TOPIC is een geheime kanaalnaam: wie hem kent, kan meelezen.
   Daarom ook hier geen persoonsgegevens, alleen datum/aantallen en een link naar Beheer. */
async function sendNtfy(env, b, id, site) {
  if (!env.NTFY_TOPIC) return;
  const server = (env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
  const body = `${fdate(b.start)}${b.eind !== b.start ? ' t/m ' + fdate(b.eind) : ''} · ${b.fietsen} fiets${b.fietsen > 1 ? 'en' : ''} · ${b.helmen} helm${b.helmen === 1 ? '' : 'en'} · ${eur(b.prijs)}${b.kamer ? '\nHotelgast: kamer ' + b.kamer : ''}\nTik om Beheer te openen.`;
  try {
    const r = await fetch(`${server}/${encodeURIComponent(env.NTFY_TOPIC)}`, {
      method: 'POST',
      headers: { Title: `Nieuwe reservering ${id}`, Click: `${site}/beheer/`, Tags: 'bike', Priority: 'high' },
      body,
    });
    if (!r.ok) console.log('ntfy fout', r.status, (await r.text()).slice(0, 200));
  } catch (e) { console.log('ntfy fout', e.message); }
}

async function sendWhatsApp(env, text) {
  const people = [[env.TEL_LARS, env.CALLMEBOT_KEY_LARS], [env.TEL_KARSTEN, env.CALLMEBOT_KEY_KARSTEN]];
  await Promise.all(people.filter(([tel, key]) => tel && key).map(async ([tel, key]) => {
    const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(tel)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(key)}`;
    try {
      const r = await fetch(url);
      if (!r.ok) console.log('CallMeBot fout', tel.slice(-4), r.status, (await r.text()).slice(0, 200));
    } catch (e) { console.log('CallMeBot fout', tel.slice(-4), e.message); }
  }));
}

function mailText(b, id, env, site) {
  const c = cfg(env), iban = env.IBAN || '';
  const range = (sep, l) => fdate(b.start, l) + (b.eind !== b.start ? sep + fdate(b.eind, l) : '');
  const lars = env.TEL_LARS_DISPLAY || '06-21373426', karsten = env.TEL_KARSTEN_DISPLAY || '06-45641823';
  if (b.lang === 'de') return {
    subject: `Buchung bestätigt ${id} – KL Rentals`,
    text: `Guten Tag ${b.naam},

vielen Dank für Ihre Buchung!

Buchungsnummer: ${id}
Datum: ${range(' – ', 'de')}
Räder: ${b.fietsen} · Helme: ${b.helmen}
Gesamt: ${eur(b.prijs)}

Abholung: Schlüssel an der Rezeption von Hotel Kuik (Ruinen), ab ${c.ophalen} Uhr. Die Räder stehen im Fahrradschuppen des Hotels bereit. Rückgabe vor ${c.terug} Uhr.

Bezahlung: ${iban ? `bitte ${eur(b.prijs)} an ${iban} (KL Rentals) überweisen, Verwendungszweck ${id}. Bezahlen bei der Abholung ist auch möglich.` : 'bei der Abholung oder per Zahlungslink.'}
Kostenlose Stornierung bis 24 Stunden vor dem Miettag.

Anleitung für das E-Bike, Radrouten und die Allgemeinen Bedingungen: ${site}/
Fragen? Lars ${lars} · Karsten ${karsten} (auch WhatsApp)

Viel Spaß beim Radfahren!
KL Rentals` };
  if (b.lang === 'en') return {
    subject: `Booking confirmed ${id} – KL Rentals`,
    text: `Dear ${b.naam},

Thank you for your booking!

Booking number: ${id}
Date: ${range(' – ', 'en')}
Bikes: ${b.fietsen} · Helmets: ${b.helmen}
Total: ${eur(b.prijs)}

Pick-up: collect the keys at the Hotel Kuik reception (Ruinen) from ${c.ophalen}. The bikes are ready in the hotel bike shed. Please return before ${c.terug}.

Payment: ${iban ? `transfer ${eur(b.prijs)} to ${iban} (KL Rentals), reference ${id}. You can also pay at pick-up.` : 'at pick-up or via a payment link.'}
Free cancellation up to 24 hours before your rental day.

E-bike manual, cycling routes and the terms and conditions: ${site}/
Questions? Lars ${lars} · Karsten ${karsten} (also WhatsApp)

Enjoy your ride!
KL Rentals` };
  return {
    subject: `Reservering bevestigd ${id} – KL Rentals`,
    text: `Beste ${b.naam},

Bedankt voor uw reservering!

Reserveringsnummer: ${id}
Datum: ${range(' t/m ', 'nl')}
Fietsen: ${b.fietsen} · Helmen: ${b.helmen}
Totaal: ${eur(b.prijs)}

Ophalen: haal de sleutels op bij de receptie van Hotel Kuik (Ruinen), vanaf ${c.ophalen} uur. De fietsen staan klaar in de fietsenstalling van het hotel. Terugbrengen vóór ${c.terug} uur.

Betalen: ${iban ? `maak ${eur(b.prijs)} over naar ${iban} t.n.v. KL Rentals, onder vermelding van ${id}. Betalen bij het ophalen kan ook.` : 'bij het ophalen of via een betaalverzoek.'}
Gratis annuleren tot 24 uur voor de huurdag.

Handleiding van de e-bike, fietsroutes en de algemene voorwaarden: ${site}/
Vragen? Lars ${lars} · Karsten ${karsten} (ook WhatsApp)

Veel fietsplezier!
KL Rentals` };
}

async function sendMail(env, b, id, site) {
  if (!env.RESEND_API_KEY || !b.email) return;
  const m = mailText(b, id, env, site);
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.MAIL_FROM || 'KL Rentals <reserveren@klrentals.nl>',
        to: [b.email],
        reply_to: env.MAIL_REPLY_TO || undefined,
        subject: m.subject,
        text: m.text,
      }),
    });
    if (!r.ok) console.log('Resend fout', r.status, (await r.text()).slice(0, 300));
  } catch (e) { console.log('Resend fout', e.message); }
}

/* ---------- beheer-login (Supabase Auth) ---------- */
const ADMIN_NAMES = { lars: 'Lars', karsten: 'Karsten' };
async function adminUser(req, env) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return { error: 'Niet ingelogd.', reason: 'token' };
  const r = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_SECRET_KEY, authorization: `Bearer ${token}` },
  });
  if (!r.ok) return { error: 'Je sessie is verlopen of ongeldig. Log opnieuw in.', reason: 'token' };
  const user = await r.json();
  const email = String(user.email || '').toLowerCase();
  const allowed = String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
  if (!email || !allowed.includes(email))
    return { error: `Ingelogd als ${email || '?'}, maar dit adres staat niet in ADMIN_EMAILS.`, reason: 'not_admin' };
  const local = email.split('@')[0];
  return { email, who: Object.entries(ADMIN_NAMES).find(([k]) => local.includes(k))?.[1] || 'Lars' };
}

/* ---------- routes ---------- */
async function handleApi(req, env, ctx, url) {
  const path = url.pathname, method = req.method;

  if (path === '/api/config' && method === 'GET')
    return json({ supabaseUrl: env.SUPABASE_URL, supabaseKey: env.SUPABASE_PUBLISHABLE_KEY || '' });

  // Controlepagina: laat zien wat er is ingesteld (nooit de waarden zelf)
  if (path === '/api/status' && method === 'GET') {
    const st = {
      versie: 'supabase-1',
      SUPABASE_URL: !!env.SUPABASE_URL && !env.SUPABASE_URL.includes('VUL-IN'),
      SUPABASE_PUBLISHABLE_KEY: !!env.SUPABASE_PUBLISHABLE_KEY,
      SUPABASE_SECRET_KEY: !!env.SUPABASE_SECRET_KEY,
      ADMIN_EMAILS: String(env.ADMIN_EMAILS || '').split(',').map(x => x.trim()).filter(Boolean).map(e => e.slice(0, 3) + '…@' + e.split('@')[1]),
      NTFY_TOPIC: !!env.NTFY_TOPIC,
      CALLMEBOT_KEY_LARS: !!env.CALLMEBOT_KEY_LARS,
      CALLMEBOT_KEY_KARSTEN: !!env.CALLMEBOT_KEY_KARSTEN,
      RESEND_API_KEY: !!env.RESEND_API_KEY,
      database: 'niet getest',
    };
    if (st.SUPABASE_URL && st.SUPABASE_SECRET_KEY) {
      try { await sb(env, 'bookings?select=id&limit=1'); st.database = 'ok'; }
      catch (e) { st.database = /bookings|relation|schema cache/i.test(e.message) ? 'tabel ontbreekt: voer het SQL-bestand uit' : e.status === 401 ? 'secret key klopt niet' : 'fout: ' + e.message.slice(0, 120); }
    }
    return json(st);
  }

  if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return json({ error: 'Supabase niet gekoppeld' }, 500);

  if (path === '/api/availability' && method === 'GET') {
    const today = todayNL();
    let from = url.searchParams.get('from') || today, to = url.searchParams.get('to') || addD(today, 365);
    if (!validDate(from) || !validDate(to) || to < from || nDays(from, to) > 400) return json({ error: 'bad range' }, 400);
    return json({ cfg: cfg(env), today, days: await usage(env, from, to) }, 200, { 'cache-control': 'no-store' });
  }

  const readBody = async () => {
    if (!(req.headers.get('content-type') || '').includes('application/json')) return null;
    try { return await req.json(); } catch { return null; }
  };

  if (path === '/api/bookings' && method === 'POST') {
    const body = await readBody();
    if (!body) return json({ error: 'bad request' }, 400);
    if (body.website) return json({ error: 'e_fields' }, 400); // honeypot voor spam-bots
    const { booking: b, error } = parseBooking(body, env);
    if (error) return json({ error }, 400);
    const prob = await capacityProblem(env, b);
    if (prob) return json({ error: 'e_full', ...prob }, 409);
    const id = await insertBooking(env, b);
    if (!id) return json({ error: 'e_full', ...(await capacityProblem(env, b) || {}) }, 409);
    ctx.waitUntil(Promise.all([sendNtfy(env, b, id, url.origin), sendWhatsApp(env, waText(b, id, url.origin)), sendMail(env, b, id, url.origin)]));
    return json({ id, start: b.start, end: b.eind, fietsen: b.fietsen, helmen: b.helmen, prijs: b.prijs });
  }

  /* ----- beheer ----- */
  if (path.startsWith('/api/admin/')) {
    const user = await adminUser(req, env);
    if (user.error) return json(user, 401);
    const who = user.who;

    if (path === '/api/admin/me' && method === 'GET') return json({ who, cfg: cfg(env), today: todayNL() });

    if (path === '/api/admin/bookings' && method === 'GET') {
      return json({ bookings: await sb(env, 'bookings?select=*&order=start.desc,id.desc&limit=1000') });
    }
    if (path === '/api/admin/bookings' && method === 'POST') {
      const body = await readBody();
      if (!body) return json({ error: 'bad request' }, 400);
      const { booking: b, error } = parseBooking(body, env, { admin: true });
      if (error) return json({ error }, 400);
      const prob = await capacityProblem(env, b);
      if (prob) return json({ error: 'e_full', ...prob }, 409);
      const id = await insertBooking(env, b);
      if (!id) return json({ error: 'e_full' }, 409);
      if (body.melden) ctx.waitUntil(sendMail(env, b, id, url.origin));
      return json({ id });
    }
    const m = path.match(/^\/api\/admin\/bookings\/(KL-\d{4}-\d{3,})\/(pay|unpay|cancel)$/);
    if (m && method === 'POST') {
      const [, id, action] = m, body = (await readBody()) || {};
      let patch;
      if (action === 'pay') {
        patch = {
          pay_status: 'betaald',
          pay_door: ['Lars', 'Karsten'].includes(body.door) ? body.door : who,
          pay_methode: ['Tikkie', 'Overboeking', 'Contant', 'Betaalverzoek'].includes(body.methode) ? body.methode : 'Tikkie',
          pay_datum: validDate(body.datum) ? body.datum : todayNL(),
        };
      } else if (action === 'unpay') patch = { pay_status: 'open', pay_door: null, pay_methode: null, pay_datum: null };
      else patch = { status: 'geannuleerd' };
      await sb(env, `bookings?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: patch, prefer: 'return=minimal' });
      return json({ ok: true });
    }
    return json({ error: 'not found' }, 404);
  }
  return json({ error: 'not found' }, 404);
}

/* AVG: e-mail, telefoon en opmerking wissen 14 dagen na de eerste huurdag (als betaald of geannuleerd). */
async function purge(env) {
  const limit = addD(todayNL(), -14);
  await sb(env, `bookings?start=lt.${limit}&gewist=is.null&or=(pay_status.eq.betaald,status.eq.geannuleerd)`,
    { method: 'PATCH', body: { email: '', tel: '', opm: '', gewist: todayNL() }, prefer: 'return=minimal' });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await handleApi(req, env, ctx, url); }
      catch (e) { console.log('API fout', e.stack || e.message); return json({ error: 'server' }, 500); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(purge(env)); },
};
