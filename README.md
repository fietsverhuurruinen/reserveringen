# KL Rentals – website en reserveringen

E-bike verhuur in Ruinen (sleutels bij Hotel Kuik).

| Onderdeel | Wat |
|---|---|
| **GitHub** | De code. Elke push naar `main` zet Cloudflare automatisch live. |
| **Cloudflare Workers** | Host de site (`public/`) en de server (`src/index.js`). |
| **Supabase** | Database met reserveringen + inloggen voor Beheer. |
| **ntfy** | Gratis pushmelding op de telefoon van Lars en Karsten bij elke boeking (zonder klantgegevens). |
| **Resend** | Bevestigingsmail naar de klant. |

- Klantsite: `/` (NL/EN/DE). Kalender toont echte beschikbaarheid; dubbel boeken kan niet.
- Beheer: `/beheer/` (knop rechtsboven). Vandaag/morgen ophalen, betalingen, annuleren, handmatige boekingen.
- Elke nacht worden e-mail, telefoon en opmerking gewist van reserveringen die 14 dagen voorbij zijn
  en betaald of geannuleerd zijn (AVG, zoals in de privacyverklaring).

## Eenmalig instellen

### 1. Supabase
1. **SQL Editor → New query**: plak de inhoud van `supabase/migrations/20261126000000_init.sql` en klik **Run**.
2. **Authentication → Users → Add user → Create new user**: maak een account voor Lars en voor Karsten
   (e-mail + wachtwoord, vink *Auto Confirm User* aan).
3. **Authentication → Sign In / Providers**: zet *Allow new users to sign up* **uit**.
4. **Authentication → URL Configuration**: Site URL = het adres van de site (nodig voor "wachtwoord vergeten").
5. **Project Settings → API Keys**: hier staan de Project URL, de *publishable key* en de *secret key*.

### 2. `wrangler.jsonc` invullen (openbare gegevens)
`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` en `ADMIN_EMAILS` (de e-mailadressen van Lars en Karsten,
gescheiden door een komma; alleen die mogen in Beheer). Optioneel `IBAN`, dan komt dat in de bevestigingsmail.

### 3. ntfy (melding bij nieuwe boeking)
1. Installeer de app **ntfy** (App Store / Google Play) op de telefoon van Lars en Karsten.
2. Kies in de app **+** / *Subscribe to topic* en vul de geheime kanaalnaam in (dezelfde als `NTFY_TOPIC` hieronder).
3. Zet die kanaalnaam in Cloudflare als secret `NTFY_TOPIC`.
Wie de kanaalnaam kent kan meelezen; daarom staan er geen klantgegevens in de melding.
(CallMeBot voor WhatsApp wordt ook nog ondersteund via `CALLMEBOT_KEY_LARS` / `CALLMEBOT_KEY_KARSTEN`, maar neemt nu geen nieuwe gebruikers aan.)

### 4. Resend (mail naar de klant)
Account op https://resend.com → **Domains → Add domain** `klrentals.nl` → zet de getoonde DNS-records
bij je domeinbeheerder → **API Keys → Create**. Afzender staat in `MAIL_FROM` in `wrangler.jsonc`.

### 5. Geheime sleutels in Cloudflare
Workers & Pages → `reserveringen` → **Settings → Variables and Secrets → Add** (type *Secret*):

| Naam | Waarde |
|---|---|
| `SUPABASE_SECRET_KEY` | Supabase secret key |
| `RESEND_API_KEY` | Resend API key |
| `NTFY_TOPIC` | geheime kanaalnaam voor de ntfy-app |

Zet deze sleutels **nooit** in GitHub.

### 6. Cloudflare koppelen aan GitHub
Workers & Pages → Create → Import a repository → `fietsverhuurruinen/reserveringen`.
Build command leeg, Deploy command `npx wrangler deploy`. Eigen domein: Settings → Domains & Routes.

## Aanpassen
Prijzen, aantal fietsen/helmen en tijden: `vars` in `wrangler.jsonc` (de server rekent daarmee).
Teksten van de site: `public/index.html`. Mailteksten en de pushmelding: `src/index.js`.
