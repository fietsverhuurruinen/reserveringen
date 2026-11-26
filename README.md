# KL Rentals – website

Statische website voor de e-bike verhuur van KL Rentals in Ruinen (sleutels bij Hotel Kuik).
Eén pagina (`index.html`), geen build-stap nodig.

## Hoe een reservering werkt

De klant kiest een datum, het aantal fietsen en helmen, vult zijn of haar gegevens in en
krijgt daarna een knop om de aanvraag via **WhatsApp** naar Lars of Karsten te sturen
(het bericht staat al klaar). Jullie bevestigen zelf terug.

Let op: er is nog geen database. De beschikbaarheidskalender weet dus niet welke
fietsen al verhuurd zijn en toont altijd alle 6 als vrij. Controleer dat zelf voordat je bevestigt.

## Live zetten op Cloudflare (Workers)

De site staat in de map `public/`; `wrangler.jsonc` vertelt Cloudflare dat.

1. Cloudflare → **Workers & Pages → Create → Import a repository**.
2. Kies `fietsverhuurruinen/reserveringen`.
3. Project name: `reserveringen` · Build command: *(leeg)* · Deploy command: `npx wrangler deploy`.
4. **Deploy**. De site komt op `https://reserveringen.<account>.workers.dev`.
5. Eigen domein: in het project → **Settings → Domains & Routes → Add → Custom domain**.

Iedere push naar `main` zet de site automatisch opnieuw live.

## Aanpassen

Prijzen, openingstijden, aantal fietsen en telefoonnummers staan bovenin het script
van `public/index.html`, in de functie `seed()` → `settings`.
