<div align="center">

# 🧺 CartBatch

**Minimum order? Not again.**

Students at the same university combine small Instamart and Blinkit orders to reach the store minimum, so nobody pays a small-cart fee or buys filler items they didn't want.

**[Live site → cartbatch-x4au.netlify.app](https://cartbatch-x4au.netlify.app)** · [Discord](https://discord.gg/SJAydsDwAx)

![CartBatch landing page](docs/screenshots/landing.jpg)

</div>

## The problem

Quick-commerce apps charge extra when your cart is below the minimum, which is often around ₹99. If you only want a ₹40 milkshake, you either pay the fee or buy things you don't need. Plenty of students on the same campus are in the same spot at the same time.

## How it works

1. **Post a craving.** Drop an Instamart or Blinkit product link into your campus feed and say whether you can host.
2. **Find your batch.** Students at your university join with their own items until the cart clears the minimum.
3. **Split the checkout.** The host uploads the store's real checkout. CartBatch splits shared fees exactly, and every member approves their share.
4. **Pick up on campus.** The host orders and hands items over, and pickup and payment are tracked.

| Campus feed | Batch chat and checkout split |
|---|---|
| ![Campus feed](docs/screenshots/campus-feed.jpg) | ![Batch checkout](docs/screenshots/batch-checkout.jpg) |

| Dark mode | University picker on a phone |
|---|---|
| ![Dark mode](docs/screenshots/batch-dark.jpg) | <img src="docs/screenshots/phone-signin.jpg" alt="Phone sign-in" width="260"> |

## Features

- **Verified campuses only:** passwordless sign-in with a one-time code sent to a university email. A database hook rejects signups from other domains.
- **Campus feeds:** each university sees only its own requests. Several email domains can share a feed (for example `manit.ac.in` and `stu.manit.ac.in`).
- **Fair checkout splits:** fees and discounts are split in exact paise, equally or by custom amounts. Shares always add up to the store total.
- **Versioned approvals:** if the bill changes, everyone has to approve again, and a fresh receipt screenshot is required.
- **Private receipts:** screenshots are kept in private storage and are visible only to members of that checkout.
- **Pickup and payment tracking**, issue reports and a batch chat.
- **Profile** with name editing and a light, dark or system theme.
- **"Request your university"** form for campuses that aren't supported yet.
- **Abuse protection:** rate limits, strict origin and host checks, a content security policy, and automatic cleanup of inactive data.

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | Vanilla HTML, CSS and JavaScript with no framework or build step; responsive, with a light/dark theme |
| Backend | Node.js 24 (ES modules) with **no npm dependencies**. One request handler runs locally and on Netlify Functions. |
| Data | Supabase Postgres through PostgREST, with row-level security and optimistic locking. Receipts are in Supabase Storage. |
| Auth | Supabase email OTP, a Postgres "before user created" hook and HttpOnly session cookies |
| Email | Brevo SMTP |
| Hosting | Netlify (static pages, functions and an hourly scheduled cleanup) |
| Tests | Node's built-in test runner, with end-to-end flows against SQLite and a simulated Supabase |

```
Browser ──► Netlify CDN (public/) ──► Netlify Function /api/* (app.mjs)
                                          ├─► Supabase Auth (OTP via Brevo)
                                          ├─► Supabase Postgres (users, sessions, batches, rate limits)
                                          └─► Supabase Storage (private receipt screenshots)
```

---

## Developer guide

### Run the local demo

Requires Node.js 24+. There's nothing to install.

```bash
npm run demo
```

Open **http://localhost:4173**, pick a fictional university and student, and enter the demo code shown on screen. Use a separate browser profile for a second student. Kiran, Maya and Dev share Ridgeway University; Isha is at Lakeview Institute. On Windows you can also double-click `Start CartBatch.cmd`.

### Run the tests

```bash
npm test
```

The tests cover campus isolation, private screenshots, versioned approval, exact split arithmetic, checkout changes, pickup, rate limits, the Netlify function running against a simulated Supabase (including concurrent edits), migration and cleanup.

### Project layout

| Path | Purpose |
|---|---|
| `app.mjs` | API logic (web `Request` → `Response`), shared by every host |
| `domain.mjs` | Batch, checkout and split rules |
| `store-supabase.mjs` / `store-sqlite.mjs` | Storage backends with the same interface |
| `supabase-auth.mjs` | Sending and verifying OTP codes |
| `netlify/` | Netlify entry points (API and hourly cleanup) |
| `server.mjs` | Local and self-hosted Node server (SQLite) |
| `public/` | Pages, styles, scripts and art, including `terms.html` and `privacy.html` |
| `supabase/` | Database schema and the signup domain hook |
| `deploy/` | systemd, Caddy and installer files for self-hosting |

### Deploy on Netlify with Supabase (free)

1. **Database:** in the Supabase SQL Editor, run [`supabase/schema.sql`](supabase/schema.sql) and [`supabase/campus-signup-hook.sql`](supabase/campus-signup-hook.sql), then enable `public.cartbatch_check_signup_domain` as the **Before User Created** hook (Authentication → Hooks).
2. **Supabase Auth:**
   - Set up custom SMTP. Brevo works with `smtp-relay.brevo.com`; use port **2525** if 587 times out.
   - Set the email OTP length to 6 and the expiry to 600 seconds.
   - Use `{{ .Token }}` in the **Magic Link** and **Confirm signup** templates.
   - Set the **Site URL** to your site.
3. **Netlify environment variables:**

   | Name | Value |
   |---|---|
   | `CARTBATCH_ORIGIN` | `https://<your-site>.netlify.app` |
   | `CARTBATCH_CAMPUSES` | `{"manit.ac.in":"MANIT","stu.manit.ac.in":"MANIT"}` |
   | `SUPABASE_URL` | Supabase project URL |
   | `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` |
   | `SUPABASE_SECRET_KEY` | `sb_secret_…`, marked **secret**. It must never reach the browser. |

4. **Deploy:** link this repository in Netlify and leave the build command empty, because `netlify.toml` configures the rest. `/healthz` returns `{"ok":true}` when the database is reachable.

Receipt screenshots are limited to 3 MB to fit Netlify's request size. When adding a university, update both `CARTBATCH_CAMPUSES` and the `private.cartbatch_signup_domains` table. University requests appear in the `cartbatch_university_requests` table.

### Self-hosting (Node and SQLite)

`server.mjs` runs CartBatch as one Node process with SQLite, behind a TLS reverse proxy. See [`.env.example`](.env.example) for the settings.

- **One-command install:** on an Ubuntu VM (for example Oracle Cloud Always Free), run:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/ishanshaji/cartbatch/main/deploy/install.sh | sudo bash
  ```
  It installs Node and Caddy, gets HTTPS and sets up daily backups.
- **Docker:**
  ```bash
  docker build -t cartbatch .
  ```
  ```bash
  docker run -d --env-file .env -p 127.0.0.1:4173:4173 -v cartbatch-data:/data cartbatch
  ```
- **Backups:** `npm run backup` takes a verified snapshot (sessions are removed) into `data/backups`.
- **Production guards:** the server refuses to start without a public HTTPS origin, campuses and an email provider. Set `CARTBATCH_TRUST_PROXY=1` behind a proxy so rate limits apply per student. Inactive batches are deleted after `CARTBATCH_RETENTION_DAYS` (default 90).

### Notes

CartBatch is an independent student project and is not affiliated with Swiggy Instamart, Blinkit or any university. Orders and payments happen on the store's app and directly between students. See the [Terms](https://cartbatch-x4au.netlify.app/terms) and [Privacy Policy](https://cartbatch-x4au.netlify.app/privacy).

Questions or feedback: [Discord](https://discord.gg/SJAydsDwAx).
