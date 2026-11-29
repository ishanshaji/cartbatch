# CartBatch

CartBatch helps university students combine Instamart and Blinkit orders to reach the store’s order minimum without buying extra items they didn’t want. Students can also divide any shared fees and approve the exact checkout together. This package contains the local web app, backend, generated landing-page art, and test suite. It runs on Node.js 24 or newer with no package installation.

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

Each exact domain has its own feed. Batch chats and checkout screenshots are only available to batch members. The app binds to `127.0.0.1` by default. Set `PORT` to change the local port. Demo data is saved at `data/demo.sqlite` and verified-account data is saved at `data/cartbatch.sqlite`.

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

The tests use a temporary database and cover campus isolation, private screenshots, versioned approval, exact split arithmetic, checkout changes, pickup, and persistence after restart.

## Running a campus alpha

Use one Node process with persistent SQLite storage. For a campus pilot behind a TLS reverse proxy, set `NODE_ENV=production`, set `CARTBATCH_ORIGIN` to the exact public HTTPS origin, and keep the Node listener on loopback. Have the proxy pass the original Host header and accept public traffic only over HTTPS. The app checks the public origin, sets Secure cookies and refuses demo mode in production. OTP limits use the socket peer address, so students behind the same proxy share its request limit.

Before inviting students, complete a first-time and returning sign-in with an inbox you control at the exact allowed domain. Confirm a real code arrives, sign out, and verify a new code works. The included automated tests use fixtures for email delivery.

Run `npm run backup` to make a consistent, verified snapshot of the real database in the configured data directory’s `backups` folder. For fictional data, run `npm run backup -- --demo`. Snapshots omit active sessions so every student signs in again after recovery. Store backups privately on a separate disk. To rehearse recovery, copy a snapshot into an empty directory as `cartbatch.sqlite` (or `demo.sqlite`), set `CARTBATCH_DATA` to that directory, then start a separate instance on a free port. A public alpha requires an operator to manage access to these files, available disk space, and backups.
