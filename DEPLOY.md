# Putting the app online (free)

| Part | Where | Plan |
|---|---|---|
| Database | Neon (already in use) | Free |
| Uploaded files | Cloudflare R2 | Free up to 10 GB (asks for a card to verify) |
| API | Render, Frankfurt | Free (sleeps after 15 min idle, ~1 min to wake) |
| Web app | Vercel, `*.vercel.app` | Free |

Secrets are only ever typed in the services' own dashboards and your `.env`, never in the code or a chat.

## 1. Neon: new password

Neon → project → **Roles** → reset the password of the app's role. Copy the two new URLs
(pooled and direct) from **Connect**, and put them in `apps/api/.env` on your computer too.

## 2. Cloudflare R2: the files

1. dash.cloudflare.com → **R2 Object Storage** → **Create bucket** → name `masheed-sales-files`, location *Europe (EEUR)*. Keep it private (no public access).
2. **R2 → Manage API tokens → Create API token** → permission *Object Read & Write*, only that bucket.
3. Keep: Account ID, Access Key ID, Secret Access Key (shown once).
4. On your computer, add to `apps/api/.env`:
   ```
   R2_ACCOUNT_ID=...
   R2_ACCESS_KEY_ID=...
   R2_SECRET_ACCESS_KEY=...
   R2_BUCKET=masheed-sales-files
   ```
5. Copy your existing files up (safe to run again): `cd apps/api` → `npm run files:to-r2`.

## 3. Render: the API

1. render.com → sign in with GitHub → **New → Blueprint** → choose `masheedSalesHelper` → it reads `render.yaml`.
2. Fill the empty values:
   - `DATABASE_URL` / `DATABASE_URL_UNPOOLED`: the new Neon URLs
   - `R2_*`: the same four values as above
   - `SMTP_USER`, `MAIL_FROM`: your Gmail; `SMTP_PASS`: the Gmail app password
   - `WEB_ORIGIN`: leave `https://example.vercel.app` for now (fixed in step 5)
3. **Apply**. When it's live, open `https://<name>.onrender.com/health` → `{"ok":true}`.
4. Service → **Environment** → copy the generated `INTERNAL_KEY` value (for Vercel).

## 4. Vercel: the web app

1. vercel.com → sign in with GitHub → **Add New → Project** → `masheedSalesHelper`.
2. **Root Directory**: `apps/web` (framework: Next.js).
3. Environment variables:
   - `API_URL` = `https://<name>.onrender.com`
   - `INTERNAL_KEY` = the value copied from Render
4. **Deploy**. Note the address, e.g. `https://masheed-sales.vercel.app`.

## 5. Connect them

Render → API → Environment → `WEB_ORIGIN` = the Vercel address (https, no trailing slash) → save (it redeploys).

## 6. Check

- Open the Vercel address → sign in (first visit after a quiet time can take a minute: Render is waking up; refresh if it times out).
- Settings → **Send a test email**; open an order document (it comes from R2).
- Profile → turn on **two-step sign-in**.

## Later

- Always-on (alerts exactly at 8:30, no wake-up wait): Render → API → **Instance type → Starter** ($7/month). Nothing else changes.
- Own domain: buy it, then Vercel → Project → **Domains**, and update `WEB_ORIGIN` on Render.
- Locked out: on your computer, `cd apps/api` → `npm run security -- disable-2fa you@...` (it uses the same Neon database).
