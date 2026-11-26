# KL Rentals – website

Statische website voor de e-bike verhuur van KL Rentals in Ruinen (sleutels bij Hotel Kuik).
Eén pagina (`index.html`), geen build-stap nodig.

## Hoe een reservering werkt

De klant kiest een datum, het aantal fietsen en helmen, vult zijn of haar gegevens in en
krijgt daarna een knop om de aanvraag via **WhatsApp** naar Lars of Karsten te sturen
(het bericht staat al klaar). Jullie bevestigen zelf terug.

Let op: er is nog geen database. De beschikbaarheidskalender weet dus niet welke
fietsen al verhuurd zijn en toont altijd alle 6 als vrij. Controleer dat zelf voordat je bevestigt.

## Live zetten op Cloudflare Pages

1. Ga in Cloudflare naar **Workers & Pages → Create → Pages → Connect to Git**.
2. Kies de repository `fietsverhuurruinen/reserveringen`, branch `main`.
3. Build-instellingen:
   - Framework preset: **None**
   - Build command: *(leeg laten)*
   - Build output directory: `/`
4. **Save and Deploy**. De site komt op `https://<projectnaam>.pages.dev`.
5. Eigen domein (bijv. `klrentals.nl`): in het Pages-project → **Custom domains → Set up a custom domain**.

Iedere push naar `main` zet de site automatisch opnieuw live.

## Aanpassen

Prijzen, openingstijden, aantal fietsen en telefoonnummers staan bovenin het script
van `index.html`, in de functie `seed()` → `settings`.
