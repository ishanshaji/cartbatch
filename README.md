# CartBatch

CartBatch helps university students combine Instamart and Blinkit orders to reach the store’s order minimum without buying extra items they didn’t want. Students can also divide any shared fees and approve the exact checkout together. This package contains the local web app, backend, generated landing-page art, and test suite. It runs on Node.js 24 or newer with no package installation. See [Deploying to production](#deploying-to-production) for hosting it for real students.

## Run the local demo

On Windows, double-click `Start CartBatch.cmd`, or open a terminal in this folder and run:

```powershell
npm run demo
```

Open **http://localhost:4173**. Choose **Go CartBatching** or **Campus sign-in** and select a fictional student. Enter the six-digit demo code shown on the verification screen. Use a separate incognito window or browser profile for another student.

Kiran, Maya and Dev share Ridgeway University. Isha sees Lakeview Institute. Seeded requests appear on the first demo run and expire after 15 minutes. Post fresh requests any time. The demo is restricted to loopback, uses fictional domains, and stores its data separately from real accounts.

## Enable university email verification with Supabase

1. Copy `.env.example` to `.env` or use the existing local configuration. Set `SUPABASE_URL` to the project’s HTTPS API origin and `SUPABASE_PUBLISHABLE_KEY` to its publishable key. Set `CARTBATCH_CAMPUSES` to your exact campus email domains. Keep `.env` out of any published package.
2. In Supabase, enable the Email provider and **Confirm email**. In **Authentication → Email Templates**, put `<p>Your CartBatch code is {{ .Token }}.</p>` in both **Confirm signup** and **Magic Link**. New students receive the signup template and returning students receive the Magic Link template. See [Supabase email OTP](https://supabase.com/docs/guides/auth/auth-email-passwordless).
3. In the Supabase SQL Editor, run [the campus signup hook](supabase/campus-signup-hook.sql), then enable `public.cartbatch_check_signup_domain` as the **Before User Created** Postgres hook under **Authentication → Hooks**. The supplied SQL allows `manit.ac.in`. When adding universities, update this table and `CARTBATCH_CAMPUSES` together. See [Supabase signup hooks](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook).
4. Configure custom SMTP in Supabase. For a small pilot, a Gmail account with 2-Step Verification and App Passwords can send through `smtp.gmail.com` on port `587`. Enter the full Gmail address as sender and username, `CartBatch` as sender name, and the Google App Password directly in Supabase. The university inbox receives the code. Alternatively, use Resend with a verified sending domain. Set the email OTP length to six digits for this app. [Google App Passwords](https://support.google.com/accounts/answer/185833) · [Supabase SMTP setup](https://supabase.com/kb/troubleshooting/using-google-smtp-with-supabase-custom-smtp-ZZzU4Y) · [Resend SMTP setup](https://resend.com/docs/send-with-supabase-smtp).
5. Run `npm start` and visit **http://localhost:4173/signin**. Enter a university address you can access and verify the code. **Start CartBatch.cmd** launches the fictional demo.

Example domain mapping:

```text
CARTBATCH_CAMPUSES={"students.example.edu":"Example University","mail.another.example":"Another University"}
```

Domains that map to the same university name share one feed, e.g. `{"manit.ac.in":"MANIT","stu.manit.ac.in":"MANIT"}` puts staff and student mail on the MANIT feed. Students pick their university at `/signin`. Anyone using an unsupported email is sent to `/universities`, where they can request their university. Requests are saved to the `cartbatch_university_requests` table (Supabase) or `university_requests` (SQLite). Batch chats and checkout screenshots are only available to batch members. The app binds to `127.0.0.1` by default. Set `PORT` to change the local port. Demo data is saved at `data/demo.sqlite` and verified-account data is saved at `data/cartbatch.sqlite`.

The login integration uses Supabase to confirm the email and then issues CartBatch’s local session cookie. Requests, messages, receipts, and checkout approvals still use SQLite. The original direct Resend mode remains available when both Supabase variables are empty and `RESEND_API_KEY` and `CARTBATCH_EMAIL_FROM` are set.

## Try a checkout

1. Open an Instamart request as Maya with a ₹60 item and opt to host. Join as Kiran in a separate browser profile with a ₹40 item.
2. As Maya, upload a cropped sample checkout image. Add ₹20 delivery and ₹10 handling, and enter ₹130 as the store total. Pin the checkout.
3. Approve as Kiran. As Maya, edit the checkout to add a ₹30 rain surge, update the store total to ₹160, and upload a screenshot of the revised bill. Both accounts need to approve again. Their revised shares are ₹70 and ₹90.
4. After both approvals, as Maya mark the order placed, enter the campus pickup spot, then record pickup and settlement.

CartBatch records orders, approved splits, and payments the host confirms. Checkout and payment happen through the chosen store and directly between batch members. The fee checklist is based on the [Instamart terms](https://instamart.in/instamart-terms-of-use) and [Blinkit terms](https://blinkit.com/terms).

## Run checks

```powershell
npm test
```

The tests use a temporary database and cover campus isolation, private screenshots, versioned approval, exact split arithmetic, checkout changes, pickup, persistence after restart, legacy-database migration, retention cleanup, the health check, proxy-aware rate limits and graceful shutdown. CI runs them on every push.

## Hosting on Netlify with Supabase

This is the free, serverless option. Netlify serves the pages and runs the API as a function ([`netlify/functions/api.mjs`](netlify/functions/api.mjs)). Supabase stores users, sessions, batches and rate limits in Postgres, and keeps receipt screenshots in a private Storage bucket ([`store-supabase.mjs`](store-supabase.mjs)). An hourly scheduled function cleans up expired and inactive data.

1. **Database.** In the Supabase SQL Editor, run [`supabase/schema.sql`](supabase/schema.sql) and [the campus signup hook](supabase/campus-signup-hook.sql). The tables have row-level security on and no public grants, so only the server can read them.
2. **Netlify environment variables** (Project configuration → Environment variables):

   | Name | Value |
   |---|---|
   | `CARTBATCH_ORIGIN` | `https://<your-site>.netlify.app` |
   | `CARTBATCH_CAMPUSES` | `{"manit.ac.in":"MANIT"}` |
   | `SUPABASE_URL` | The Supabase project URL |
   | `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` |
   | `SUPABASE_SECRET_KEY` | `sb_secret_…` from Supabase → Project Settings → API Keys. Mark it **secret**. It must never reach the browser. |

3. **Deploy.** In Netlify, open the project and choose **Link repository** (Project configuration → Build & deploy), pick this GitHub repository and its branch, and leave the build command empty. `netlify.toml` already sets everything else. Each push redeploys.
4. **Supabase Auth.** Complete steps 2–4 of [the email setup](#enable-university-email-verification-with-supabase): the email templates, enabling the signup hook and SMTP. Then visit `/healthz`, which returns `{"ok":true}` once the database is reachable, and do a test sign-in.

Receipt screenshots are limited to 3 MB to fit Netlify's request size. Netlify functions run in the US, so each request takes a few hundred milliseconds longer than self-hosting would. That's fine for a pilot.

## Deploying to production

CartBatch runs as a single Node 24 process with SQLite on a persistent disk. Put a TLS reverse proxy in front of it.

1. **Configure.** Copy `.env.example` to `.env` (mode `600`). Set `NODE_ENV=production`, the exact public HTTPS `CARTBATCH_ORIGIN`, `CARTBATCH_CAMPUSES` and the Supabase values. The server won't start in production without a public HTTPS origin, at least one campus and an email provider, and it refuses demo mode.
2. **Proxy.** [`deploy/Caddyfile`](deploy/Caddyfile) is a minimal example with automatic certificates. The proxy must pass the original `Host` header. Keep the Node listener on loopback. Set `CARTBATCH_TRUST_PROXY=1` only when your proxy appends `X-Forwarded-For`, so sign-in rate limits apply per student rather than to the whole campus.
3. **Run it** with one of these:
   - **systemd:** [`deploy/cartbatch.service`](deploy/cartbatch.service) restarts on failure, keeps data in `/var/lib/cartbatch` and sandboxes the process.
   - **Docker:** `docker build -t cartbatch .`, then `docker run -d --env-file .env -p 127.0.0.1:4173:4173 -v cartbatch-data:/data cartbatch`. The image runs as an unprivileged user and has a built-in health check.
4. **Monitor.** `GET /healthz` returns `200 {"ok":true}` while the database is reachable and `503` during shutdown. It answers on any Host header, so load balancers can use it. In production each request logs one JSON line (time, method, path, status, duration) to stdout. Client IPs and request bodies aren't logged. Set `CARTBATCH_ACCESS_LOG=1` to get the same log in development.
5. **Retention.** Every hour, expired sessions are deleted, and so are batches with no activity for `CARTBATCH_RETENTION_DAYS` (default 90), along with their receipt screenshots. Set it to `0` to keep everything.
6. **Shutdown.** On `SIGTERM` the server stops accepting connections, finishes in-flight requests (up to 10 seconds) and closes the database cleanly.

Before inviting students, complete a first-time and a returning sign-in with an inbox you control at the exact allowed domain. Confirm a real code arrives, sign out, and verify that a new code works. The automated tests use fixtures for email delivery.

### Free hosting on your own server

[Oracle Cloud Always Free](https://www.oracle.com/cloud/free/) (an Ampere A1 VM) and the [Google Cloud free tier](https://cloud.google.com/free/docs/free-cloud-features#compute) (an e2-micro VM in a US region) both give you a free Linux server you fully control. Create an **Ubuntu 24.04** VM, allow inbound TCP **80** and **443** in the provider's firewall (Oracle: VCN security list; Google: tick "Allow HTTP/HTTPS traffic"), SSH in, and run:

```bash
curl -fsSL https://raw.githubusercontent.com/ishanshaji/cartbatch/main/deploy/install.sh | sudo bash
```

The [installer](deploy/install.sh) installs Node 24 and Caddy, asks for your Supabase URL, publishable key and campus domains, gets an HTTPS certificate, and starts CartBatch with daily backups. Without a domain, it uses `<server-ip>.sslip.io`, a free hostname that points at your server. To use your own domain, point it at the server and pass `DOMAIN=cartbatch.example.edu`. Run the installer again to deploy updates. For a private repository, pass `REPO_URL=https://<token>@github.com/owner/repo.git`.

After installing, add the site URL to Supabase under **Authentication → URL Configuration**.

### Storage and upgrades

Users, sessions, batches and receipts are stored in separate SQLite tables, so each request touches only the rows it needs. Databases created by earlier versions, which kept everything in one JSON document, are migrated automatically and atomically on first start. Take a backup before upgrading.

### Backups

Run `npm run backup` for a consistent, verified snapshot in the data directory's `backups` folder (`npm run backup -- --demo` for the fictional data). [`deploy/cartbatch-backup.timer`](deploy/cartbatch-backup.timer) schedules one daily. Snapshots omit active sessions, so every student signs in again after a recovery. Copy snapshots to a separate disk or host and keep them private, because they contain student emails and receipts.

To rehearse recovery, copy a snapshot into an empty directory as `cartbatch.sqlite` (or `demo.sqlite`), set `CARTBATCH_DATA` to that directory and start a second instance on a free port.

### Known limits

- Run only one process per database. Sign-in codes and rate-limit counters are kept in memory, so they reset on restart and aren't shared between processes.
- Screenshots are stored inside SQLite, up to 64 MB per batch. Watch disk usage.
