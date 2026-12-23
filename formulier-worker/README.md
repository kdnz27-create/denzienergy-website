# Formulier-verzender

Verstuurt de formulieren van elektricien-hofmans.com, laadlab.com, denzienergy.com en
thuisbatterijeninstalleren.nl via Resend, in plaats van via het trage FormSubmit.

- Code: `src/index.js`. Ontvangers per site staan bovenaan in `SITES`.
- Foto's worden 14 dagen bewaard (Durable Object) en als bijlage meegestuurd.
- Online zetten gebeurt via GitHub Actions (`.github/workflows/formulier-worker.yml`).
- De sites gebruiken deze verzender zodra `SEND_URL` in hun `index.html` is ingevuld.
  Valt de verzender uit, dan sturen de sites automatisch via FormSubmit.
- Geheime sleutels staan alleen als secrets in GitHub en Cloudflare, nooit in deze map.
