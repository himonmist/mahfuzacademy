# Deploying to Hostinger (mahfuzacademy.site) with Neon

## 1. Neon database
1. Create a project at console.neon.tech, region **Asia Pacific (Singapore)** (closest to Bangladesh).
2. Copy the **pooled** connection string (host contains `-pooler`, ends with `?sslmode=require`).
3. The app creates its tables on first start; nothing else to run.

## 2. GitHub: only tested code is deployed
- `.github/workflows/ci.yml` runs `npm audit` and `npm test` on every push.
- When tests pass on `main`, CI updates the `production` branch. Hostinger deploys **only** `production`.
- So: merge to `main` → tests → automatic deploy. A failing test blocks deployment.

## 3. Hostinger Node.js app
In hPanel: **Websites → Add website → Node.js Apps** (Business/Cloud plan), then:
1. Import from GitHub: repository `himonmist/mahfuzacademy`, branch **production**.
2. Framework: Express / Other. Node version **22**. Entry file **server.js**. Build command `npm ci --omit=dev` (or `npm install`).
3. Environment variables: copy everything from `.env.example` and fill in real values:
   `NODE_ENV=production`, `APP_URL=https://mahfuzacademy.site`, `DATABASE_URL` (Neon pooled), `SESSION_SECRET` (32+ random chars),
   `COOKIE_SECURE=true`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SSLCZ_STORE_ID`, `SSLCZ_STORE_PASSWORD`, `SSLCZ_SANDBOX`, SMTP settings.
4. Domain: connect **mahfuzacademy.site** and enable the free SSL certificate. Force HTTPS.
5. Deploy. Check `https://mahfuzacademy.site/healthz` returns `{"ok":true,"db":"up"}`.
6. Optional demo content: run `npm run seed` once from the Hostinger terminal (or locally with the same `DATABASE_URL`).

## 4. SSLCommerz
1. Get sandbox credentials at developer.sslcommerz.com; test with `SSLCZ_SANDBOX=true`.
2. For live: complete merchant registration, set the live Store ID/password and `SSLCZ_SANDBOX=false`.
3. In the SSLCommerz merchant panel, set the IPN URL to `https://mahfuzacademy.site/pay/sslcommerz/ipn`.
   (Success/fail/cancel URLs are sent by the app automatically.)

## 5. After the first login
- Admin → Settings: change the admin password, set bKash/Nagad numbers, contact details, certificate signer.
- For long videos use YouTube (unlisted), Vimeo or Bunny Stream links; keep uploads for PDFs, Word files and short clips.
