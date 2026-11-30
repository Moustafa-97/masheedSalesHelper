# masheedSalesHelper

Sales tracking for reps: clients and credit limits, products, orders, collections and cheques, quotations, lost deals, and a client portal.

- `apps/api`: NestJS 12 + TypeORM + PostgreSQL (port 4000)
- `apps/web`: Next.js 16 + Tailwind, Arabic (RTL) and English (port 3000). The browser only talks to the web app; `/api/*` is forwarded to the API.

## Status

**Phase 1 (done):** sign-in by email or mobile, roles (admin / rep / client), users, clients with credit terms (reps see only their own clients; credit terms are admin-only), product catalogue (product + brand + size, unit, minimum quantity), Arabic/English.

**Product catalogue:** Products → **Import products file** (admin) reads Masheed's ERP export (`Zone, Category, Brand, Product name, Size, Color, Unit`). Names are shortened and grouped across brands (e.g. every brand's *Rebar G60 · 12mm · 12m*), each item keeps its regions and truck loads (`580 Bags`, `600 Pallet`, …), and importing a newer export updates the file's data without touching minimum quantities, active flags or renamed products.

**Phase 2 (orders):** client projects (site name, Google Maps link, contacts); orders with Masheed's SO number, prices excl. VAT and optional purchase prices (margin); a credit check on every order and edit (available = limit − opening balance − orders + payments; cash clients need a payment first); the supply message for WhatsApp without prices; POs, delivery notes, purchase and sales invoices; partial deliveries with a received/ordered counter; automatic *delivered* / *invoiced* status once quantities and documents are complete; nothing is ever deleted (removed lines, deliveries and documents stay visible with a reason) and every change is in the order's history; Excel export of orders, lines, deliveries and a per-project summary. Uploaded files are kept in `apps/api/uploads` (set `UPLOAD_DIR` to change it).

**Credit:** payments by transfer, cash, cheque or LC (a cheque or LC counts as paid once collected; an approved cheque, 100% unless stated, and a payment LC raise the available credit until then); a guarantees section per client (e-promissory notes, LCs, LGs, cheques, credit approved without a guarantee) with coverage of the limit, guarantee cheques / LCs adding approved credit, and bounced guarantee cheques flagged until replaced; statement of account (screen, print, Excel); receivables aging with payments applied oldest first; average collection days; new orders stop when an amount is past due for longer than the client's overdue-stop days (default 30, 0 = off) unless management approval is recorded; dashboard with receivables, overdue and near-limit clients, and cheques and guarantees to follow up.

**Phase 3 (quotations):** quotations saved per client and numbered by the client's code (`B2B-722-00001`, `NEW-00001` for a client without one); a new client can be added from the quotation and is kept under "new clients"; each line has the name the client reads ("Rajhi 12-32") linked to one or more catalogue items; draft → sent → accepted / lost (with reason and competitor price); accepted prices become the client's latest accepted prices and prefill the next order; PDF export laid out like Masheed's template, named "Quotation <date>" unless renamed (browser print → Save as PDF).

**Phase 4 (market):** every price carries its payment terms (cash or credit days: 2,750 cash and 2,830 on 45 days are different prices), quotations included; a competitors list added to as you go (spelling case doesn't matter; the admin can rename or merge two names); a quotation is lost with a fixed reason (price, payment terms, delivery, availability, relationship, other), the competitor, their terms and their price per line, and can be reopened; any quotation can be edited or have its status corrected (accepted ↔ lost, acceptance date, loss details) even when closed, and every change is kept in its history with before → after, line by line, to follow the negotiation; lost deals without a quotation; market prices from the market, clients or suppliers, with the lost deals' prices added automatically; an analysis page (our latest accepted price against the latest and lowest market price at the same terms, lost value by month, reason and competitor, quotation win rate); the latest market price shown under prices while quoting or ordering. Reps see their own market data; the admin sees everyone's.

**Phase 5 (alerts and security):** a morning summary by email (8:30 Riyadh by default, days and time changeable) with each rep's own follow-ups and everyone's for the admin: credit use steps (50/75/90%), collection cheques before their date, expiring and old guarantee cheques, bounced guarantees waiting for a replacement, LCs past 20 days, clients past their overdue stop, orders and sent quotations with no update for 3 days; an immediate email when a client crosses the urgent step (90%) or a cheque bounces; nothing sent twice; settings, today's list, a test email and an email log in **Settings**. Security: wrong passwords lock the sign-in (5 tries, longer each time) and warn the owner and the admin; optional two-step sign-in with an emailed code, trusted browsers for 30 days; a password change or "sign out of every device" ends every session; passwords of 10+ characters that aren't common or built on the email/phone; a sign-in log; strict browser protections (Content-Security-Policy with a per-request nonce, no framing, no sniffing), changes refused from other sites, uploaded files checked by their real content, and the API refusing to start in production with unsafe settings.

**Phase 6 (client portal):** one account per client for its procurement department, created from the client's page by an emailed invitation (48 hours, used once) where the client chooses their own password; sign-in always needs an emailed code. The client sees only: their credit limit, used and available amount, overdue and upcoming dues, their cheques, their orders with delivery progress and documents (PO, delivery notes, sales invoices — one by one or all in a ZIP), and their statement (print, Excel). Never shown: quotations, guarantees, purchase prices or invoices, margins, notes, reasons, approvals, other clients. The portal has its own endpoints that build every answer field by field, a client account can't open any internal page, and every page or file the client opens is logged on the client's page for the admin. Changing the procurement contact replaces the account and ends the old one at once. **Balance confirmations** (internal): the stamped copy handed over by the client, with the date and balance it confirms, compared with our own balance on that date, and a reminder when the last one is older than 6 months.

**Phase 7 (online):** uploaded files in Cloudflare R2 (private; the API serves them after its checks) with a script to copy existing ones up; an admin dashboard (sales and margin month by month excl. VAT, collections, receivables, top clients by sales and margin, credit risk, each rep's results); the API only answers requests that come through the web app (shared `INTERNAL_KEY`); free hosting on Render + Vercel + Neon + R2 — see **[DEPLOY.md](DEPLOY.md)**.

## Run it on Windows

Requirements: **Node.js 22 or newer** and a **PostgreSQL 16** database. Either:
- install PostgreSQL for Windows (https://www.postgresql.org/download/windows/) and create a database, or
- use a free Neon database (https://neon.tech): see **Neon** below.

```powershell
git clone https://github.com/Moustafa-97/masheedSalesHelper.git
cd masheedSalesHelper
npm run install:all

# API settings
copy apps\api\.env.example apps\api\.env
# edit apps\api\.env: DATABASE_URL, JWT_SECRET (32+ characters), ADMIN_EMAIL, ADMIN_PASSWORD

# web settings
copy apps\web\.env.example apps\web\.env.local

# create the tables and your admin account (add :demo for sample clients)
npm run seed:demo

# in two terminals
npm run dev:api
npm run dev:web
```

Open http://localhost:3000 and sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.

## Neon

Run the Neon CLI inside `apps\api` (that is where the API reads its `.env`):

```powershell
cd apps\api
npx neon@latest init -y --org-id <org-id> --project-id <project-id> --branch production --services postgres
npx neon@latest deploy
```

`deploy` writes `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) into `apps\api\.env`. You can instead copy both connection strings from the Neon console (Connect → "Connection pooling" on, then off). The API uses the pooled URL; migrations and `npm run seed` use the direct one. Neon URLs carry `sslmode=require`, so leave `DATABASE_SSL=false`.

The database holds only text and numbers. Uploaded files (POs, delivery notes, cheque images) will go to file storage, not into Postgres.

## Email (your own Gmail)

1. Google account → turn on **2-Step Verification**.
2. `myaccount.google.com/apppasswords` → create an app password (e.g. "Sales App") and copy the 16 characters.
3. In `apps/api/.env`, then restart the API:
   ```
   MAIL_PROVIDER=smtp
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USER=you@gmail.com
   SMTP_PASS=<the app password, no spaces>
   MAIL_FROM=you@gmail.com
   MAIL_FROM_NAME=Masheed Sales
   ```
4. Alerts go to each user's email in **My account**: put the address where you want to receive them.
5. **Settings → Send a test email.**

The app password only lives in `.env` (never in the database or the app). Revoke it from the same Google page if it ever leaks. Personal Outlook / Hotmail accounts can't be used: Microsoft no longer allows password sign-in for SMTP on them.

## Email (Brevo, alternative)

1. Create a free account at brevo.com.
2. In Brevo's settings, **Senders**: add your email, then click the link Brevo sends you.
3. **SMTP & API → API keys**: create a key.
4. In `apps/api/.env`: `BREVO_API_KEY=...`, `MAIL_FROM=<the sender you confirmed>`, `MAIL_FROM_NAME=Masheed Sales`, then restart the API.
5. **Settings → Send a test email.** If it lands in Spam, mark it "not spam" once. If it never arrives, Masheed's mail server is refusing mail "from masheed.com" sent by another service: IT can add Brevo's records for masheed.com (Brevo → **Domains**), which fixes it for good.

Outlook (Microsoft 365) can be used instead with `MAIL_PROVIDER=smtp` and the `SMTP_*` settings, but Microsoft turns SMTP sending off by default for every company from the end of December 2026, so it only works if Masheed's IT turns it back on.

The API sends while it runs: on this computer, a summary missed while it was off goes out as soon as it starts (same day).

## Security

- Turn on **two-step sign-in** in your profile once the test email arrives.
- Locked out (email not arriving, too many tries)? On the computer running the API: `npm run security -- disable-2fa you@masheed.com`, `npm run security -- unlock you@masheed.com` or `npm run security -- sign-out you@masheed.com` (from `apps/api`).
- Before going online: new Neon password, a new `JWT_SECRET` (`openssl rand -base64 48`), `COOKIE_SECURE=true`, `WEB_ORIGIN=https://…`. The API refuses to start in production without them.

## Tests

`npm run test:api` runs the API end-to-end tests against a separate database (`DATABASE_URL` for tests defaults to `postgres://sales:sales@localhost:5432/sales_test`; its schema is reset on every run).

## Database changes

Edit the entities, then `npm --prefix apps/api run migration:generate -- src/migrations/<Name>`, and add the new class to `apps/api/src/migrations/index.ts`. Migrations run automatically when the API starts.
