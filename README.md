# Veedea — website

Public website for Veedea Productions: films, cinemas and screenings, and (in the next build step) ticket sales.
React + TanStack Start, hosted on Vercel, data in your own Supabase project. It does not depend on any
third-party site builder.

The admin dashboard lives in its own repository and uses the same Supabase project.

## What is managed from the dashboard (not in code)
Films (title, banner, poster, trailer, cast, genres, publication, **featured film on the homepage**), every replaceable website image,
partner cinemas, Veedea events, screenings and ticket prices, Journal articles, contact details and social links.

## Set-up

1. **Supabase project** — create one at supabase.com.
2. **Database** — in *SQL Editor*, run the files in `supabase/migrations/` **in order** (0001 → 0007; run 0006 on its own before 0007).
3. **Owner account** — *Authentication → Users → Add user* (your email + a strong password), then in the SQL Editor run:
   `select public.bootstrap_owner('you@example.com');`  
   This works once; there is no public admin sign-up.
4. **Environment variables** — copy `.env.example` to `.env` and fill it in (Supabase *Project settings → API*).
   The service-role key is server-only: never prefix it with `VITE_` and never commit it.
5. **Run locally** — `npm install` then `npm run dev` (http://localhost:8080).

## Payments (Paystack) and tickets
1. In Paystack → *Settings → API Keys & Webhooks* copy your **secret key** into `PAYSTACK_SECRET_KEY` (start with the `sk_test_…` key).
2. Set the **Webhook URL** to `https://YOUR-SITE/api/public/paystack-webhook`.
3. In Paystack leave "pass fees to customers" **off**: the site already adds the processing fee at checkout (1.5% + ₦100, ₦100 waived under ₦2,500, capped at ₦2,000), so the ticket price you set is what Veedea receives.
4. Set `APP_URL` to your site's address and `TICKET_LINK_SECRET` to a long random string.
5. Test with Paystack's test cards before switching to live keys.

How a purchase is protected: seats are held for 15 minutes in the database; the price and fee are calculated by the database, never the browser;
tickets are issued only after the server asks Paystack directly about the transaction and the amount and currency match; the webhook is signature-checked
and safe to receive more than once; every ticket has its own QR code, checked against the database when scanned.

## E-mail (Resend)
Tickets always appear on the confirmation page and can be found again through **My tickets**. To e-mail them you need a sending domain:
verify it in Resend, then set `RESEND_API_KEY` and `EMAIL_FROM`. Until then e-mails wait in the queue and are sent automatically once configured
(a daily Vercel Cron job, configured in `vercel.json` and protected by `CRON_SECRET`, retries any that failed).

## Deploy (GitHub → Vercel)
1. Push this folder to a new GitHub repository (`.env` is git-ignored).
2. In Vercel: *Add New → Project →* import the repo. Framework preset **Other**; build command `npm run build`.
3. Add the environment variables from `.env.example` in *Project → Settings → Environment Variables*.
4. Deploy. Content changes made in the dashboard appear without redeploying.

## Tests
- `npm test` — unit tests (content mapping, fee preview, webhook signatures, ticket links).
- `npm run test:db` — database tests (permissions, seat reservation incl. parallel buyers, payments, scanning). Needs a local PostgreSQL;
  see `supabase/tests/README.md`.

## Layout
`src/routes` pages · `src/components` UI · `src/lib/content.ts` Supabase reads · `src/lib/*.functions.ts` server-side actions ·
`supabase/migrations` database · `public/assets` the images the site ships with (used until replaced in the dashboard).

## Status
Done: live content, featured film, image slots, film pages, cinemas/events, screening lookup, location enquiries, contact form,
Paystack popup checkout, verified payments, per-ticket QR tickets, PDF download and print, e-mail queue, guest ticket lookup.
The admin dashboard and QR scanner are in the separate `veedea-dashboard` project, which uses this same database.
Next: optional customer accounts.
