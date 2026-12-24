# AidFlow backend and coordinator dashboard

A FastAPI server in `backend/`. The iOS app sends requests to it, and the
volunteer coordinator dashboard in `dashboard/` (React, TypeScript, CSS) reads
and triages the same rows. SQLite by default, so the API runs with nothing
installed but Python 3.9+; the dashboard also needs Node to build.

## Run it

```bash
cd backend
./run.sh
```

The first run creates `.venv`, installs `requirements.txt`, and writes `.env`
with a fresh coordinator key and signing secret. It also builds the dashboard
whenever `dashboard/src` is newer than the last build. Then:

- **Dashboard:** http://localhost:8000
- **API docs:** http://localhost:8000/docs

Tests: `.venv/bin/python -m pytest -q`

## The coordinator dashboard

`dashboard/` is a Vite + React + TypeScript app styled with plain CSS
(`src/index.css`). The look comes from US road signs: a white frame, with at most
one sign per screen holding the thing to act on. Blue is a service sign, orange
a work-zone sign for a coverage gap, and a warm color always means urgency. Severity is a county route marker: filled once a
coordinator has rated a request, outlined while it's only a suggestion. Phones
get a tab bar at the bottom; everything wider has the menu across the top.

| Screen | Path |
| --- | --- |
| 01 Sign in, plus first-time setup and Forgot password | `/` |
| 02, 03, 09, 10 Sorting Queue (empty state; map beside it from 1100 px) | `/queue` |
| 04, 05 Request Review (override), 06 Assign Team | `/review/<id>` |
| 07 Coverage Map | `/coverage` |
| 08 Operations | `/operations` |
| 11 Register a volunteer shelter (public) | `/register-shelter` |
| Get help: the requester side in a browser (public) | `/get-help` |
| Assign Teams (named in the menu, not drawn) | `/teams` |

**First sign-in.** With no coordinators yet, the sign-in page becomes "Set up
the dashboard" and asks for a name, email and password. For safety this only
works from a browser on the computer running the server (http://localhost:8000),
or with the setup code if `AIDFLOW_SETUP_CODE` is set:
the server checks the connection's own address, and refuses requests that came
through a proxy. Once the first account exists, setup closes for good and
coordinators add each other from the menu under their name.

On a server you can't open a browser on, create the first coordinator from its
terminal instead:

```bash
cd backend && .venv/bin/python -m app.manage create-coordinator --email you@example.org --name "Your Name"
```

Passwords are hashed with PBKDF2-SHA256. Five wrong tries lock that email out
for 15 minutes, but only from the internet address that made them, so a
stranger can't lock a coordinator out. Forgot password emails a code; it is
never shown on screen, because anyone can ask for anyone's. If email isn't set
up, reset a password from the server's terminal:

```bash
cd backend && .venv/bin/python -m app.manage reset-password --email you@example.org
```

**Alerts.** "Turn on alerts" in the menu plays a sound and shows a banner when a
request comes in, on any screen, and a desktop notification when AidFlow is in
a background tab. A critical request gets a longer, higher sound. It's set per
browser, and one AidFlow tab has to stay open. To reach someone when none is,
set `AIDFLOW_ALERT_PHONES` or `AIDFLOW_ALERT_EMAILS`: they get a message for
each request that looks critical, up to 20 an hour.

**Live data.** The queue refreshes every 5 seconds, the other screens every
8 to 15. Nothing on any screen is sample data; every screen has an empty state.

**Severity suggestions.** Two sources, and a coordinator always makes the
final call. The app only ever shows the severity a person set.

- *Photo model* (`app/vision.py`): the ResNet-50 from AidFlowCNN.ipynb,
  fine-tuned on the MEDIC disaster images to classify damage as
  `little_or_none`, `mild` or `severe` (about 79% accurate on MEDIC's
  validation set). Every photo uploaded from the app is scored in the
  background after the upload returns, and the label, all three probabilities
  and the model version are saved with the photo. A request goes by its most
  damaged photo. The dashboard then says "Model suggests", with the model's
  confidence.
- *Text rules* (`app/triage.py`): read the need type and the requester's own
  words. Life-threatening words suggest S1 whatever the need type: chest pain,
  trapped, oxygen, carbon monoxide, a gas leak, a downed or live power line.
  No heat, a dead furnace, freezing temperatures or a stranded car suggest at
  least S2; no power or burst pipes at least S3. A "no" only cancels the word
  it's about: "no injuries" does, "no heat, chest pain" doesn't. Used alone
  when there's no photo or no model, shown as "Rules suggest".

**Don't rely on the photo model for winter weather.** It learned from photos of
storm, flood and earthquake damage, not snow, ice or cold. A photo can raise a
suggestion but never lower one, and a calm photo no longer rates a request the
words couldn't. The word lists are a safety net too: they miss misspellings and
other languages, so a person still has to read every request.

How they combine, in `severity_from_damage` and `apply_suggestion`: severe
damage suggests S2, raised to S1 when the description says a life may be at
risk (chest pain, trapped, on the roof, water rising, and so on); mild suggests
S3; little or none suggests S4. Then the more urgent of that and the text rules
wins, so a calm photo never talks down an urgent description. The queue sorts
by the coordinator's severity, then the suggestion, then time waiting. Requests
nobody could rate come after S2 and before S3. Unrated open requests get a
fresh suggestion each time the server starts.
Overriding a suggestion needs a reason, logged with the coordinator's initials.

The model's weights aren't in the repository. To make them, open
`ml/AidFlowCNN.ipynb` in Google Colab, choose **Runtime > Change runtime type >
T4 GPU**, then **Runtime > Run all**. It trains for 5 epochs (about 30 to 60
minutes), keeps the best epoch by validation macro F1, prints a test report,
checks the file loads the way `app/vision.py` loads it, and downloads
`resnet50_medic.pth`. Put that file in `backend/models/`. It loads at startup, or as soon
as the file appears. Then score photos already in the database:

```bash
cd backend && .venv/bin/python -m app.manage rescore-photos
```

Without the file (or without PyTorch), everything still runs on the text rules,
and the review screen says the photo model isn't loaded.

**Coverage Map.** The default view is a street map (OpenStreetMap, no API key
needed). Each request with a location is a pin colored by severity: solid with
its number once a coordinator has rated it, hollow and dashed while it's only a
suggestion. Team bases are dark squares, and every coverage-gap town gets a
dashed orange ring around its open requests. Click a pin for its details and
"Open request". "By town" switches to the design's block view: one block per
town, coloured being worked / silent / coverage gap.

**Get help (`/get-help`).** A public page that does what the iOS app does, so
the whole flow can be tried in a browser, on a phone or a computer. A person
picks what they need, sets their location (current location, an address
looked up on OpenStreetMap, or a pin dropped on the map), describes what's
happening, adds a photo, and sends it. The page then shows the request moving
through Received, Team assigned, Help on the way and Done, with the severity
once a coordinator sets it and the team's distance, refreshing every 5
seconds. It signs in as a guest, like the app's "Continue without an account".

To play both sides: open http://localhost:8000/get-help in one window and send
a request, then sign in to the dashboard in another window, rate it, assign a
team and mark it In Progress, and watch the first window update.

**On a phone.** Start the server, then click "Open on a phone" in the
dashboard and scan a code. The phone must be on the same Wi-Fi. Phones only
share their location with https sites, so on this address people tap the map
instead of using "Use my current location".

**Phone preview.** `cd dashboard && npm run build:demo` writes
`dist-demo/demo.html`: the whole app in one file with made-up requests and a
stand-in server (`src/demo/server.ts`). The photo model doesn't run in it.

**Developing it.** `cd dashboard && npm run dev` serves it with hot reload at
http://localhost:5173 and passes API calls to the server on :8000. Node 24 is
installed in `~/.local/node`; put `~/.local/node/bin` on your PATH, or let
`run.sh` find it. `npm run build` writes `dashboard/dist`, which the API
server serves.

## How the app reaches it

- **Simulator:** the debug build points at `http://localhost:8000`, which on
  the simulator is this Mac. Start the server, then run the app.
- **A real iPhone:** `localhost` there is the phone. Find this Mac's address
  (System Settings › General › Sharing, e.g. `your-mac.local`) and set the
  target's `AIDFLOW_API_BASE_URL` build setting to `http://your-mac.local:8000`.
  The phone and Mac must be on the same Wi-Fi.
- **Production:** set `AIDFLOW_API_BASE_URL` (Release) to your https URL.

The URL reaches the app through `AidFlow/Info.plist` (`AidFlowAPIBaseURL`),
which also allows plain HTTP to the local network only.

## The Android and iPhone app

`mobile/` is one app for both kinds of phone, made with Expo (React Native). It
does what `/get-help` does: ask for help with a location and photo, then follow
the request. It uses a guest session, so nobody needs an account. Coordinators
use the dashboard in their phone's browser.

```bash
cd mobile && npm install
npx expo start
```

It talks to https://aidflowwsss.vercel.app. To use another server, set
`EXPO_PUBLIC_API_URL` when you start or build it. Release builds need an `https`
address.

To build an Android file you can install directly (needs the Android SDK):

```bash
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
```

The result is `android/app/build/outputs/apk/release/app-release.apk`. It's
signed with a test key, which is fine for trying it out but not for Google Play.

## Signing in

There are no passwords. Sign up, sign in and changing your phone number all
work by texting a 6-digit code (or emailing one, from "Use email instead").
Verifying a code finds the account for that number, or creates it.
"Get help without an account" gives the person a guest session. If they later
sign in, their requests move to the account.

To send real codes, set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and
`TWILIO_FROM` for texts, and the `SMTP_*` values for email, in `.env`. Check
them, and everything else that matters before launch, with:

```bash
cd backend && .venv/bin/python -m app.manage check --email you@example.org --phone 317-555-0100
```

Without them, signing in by phone or email doesn't work; getting help as a guest
does. While developing, `AIDFLOW_DEV_MODE=1` writes codes to the server log and
shows them to apps on the same computer, like the simulator. A real phone never
gets them; read the log. **Never turn it on where real people use AidFlow.** If
your `.env` is from before this was off by default, change it to 0.

The same Twilio settings also text requesters when a coordinator moves their
request to Assigned, Help on the way or Done, if they left "Text updates" on.

## Coordinator API

The dashboard uses `/v1/dashboard/*` (sign-in, queue, review, triage, teams,
coverage, operations, shelters; see http://localhost:8000/docs) with a
coordinator's session token. Scripts and other tools can use the older
`/v1/coordinator/*` calls below, sending
`Authorization: Bearer <AIDFLOW_COORDINATOR_KEY>` (the key in `backend/.env`).
Other websites can't call the API unless you list them in `AIDFLOW_CORS_ORIGINS`.

| Call | What it's for |
| --- | --- |
| `GET /v1/coordinator/requests` | The queue. Filters: `status=open\|closed\|cancelled\|done`, `stage=` and `need=` (repeatable), `severity=1..4` or `severity=unscored`, `q=` (searches reference, address, details, phone, name), `sort=newest\|oldest\|severity\|updated`, `limit`, `offset`. Each item includes the requester's profile and photo URLs. |
| `GET /v1/coordinator/requests?updated_since=<server_time>` | Live updates: poll every few seconds, passing the `server_time` from the last response. |
| `GET /v1/coordinator/requests/{id or AF-0001}` | One request plus its full history (`events`). |
| `PATCH /v1/coordinator/requests/{id}` | Triage. Any of `severity` (1–4, or `null` to clear), `stage` (`received`, `assigned`, `help_on_the_way`, `done`), `reference`, `team_distance_miles`, `assigned_team`, `coordinator_notes`. The app shows the change within 15 seconds. |
| `GET /v1/coordinator/photos/{photo_id}` | A request's photo (JPEG). |
| `GET /v1/coordinator/stats` | Counts by stage, need and severity, and how many open requests nobody has scored. |
| `PUT /v1/coordinator/operation` | `{"name": "Flood Response", "area": "Hamilton County, IN", "is_active": true}` turns on the banner on the app's home screen. |

Every request gets a reference such as `AF-0042` when it arrives. Severity
starts empty ("Unscored" in the app) until a coordinator sets it.

Quick check from a terminal:

```bash
curl -H "Authorization: Bearer $(grep COORDINATOR_KEY backend/.env | cut -d= -f2)" \
  "http://localhost:8000/v1/coordinator/requests?status=open"
```

## Data

- Database: `backend/data/aidflow.sqlite3`. Tables: `users`, `requests`,
  `request_photos`, `request_events` (audit trail and decision log),
  `relief_operations`, `auth_tokens`, `otp_challenges`, `coordinators`,
  `coordinator_tokens`, `password_resets`, `volunteer_teams`, `shelters`.
  New columns are added to an existing database on startup, so data carries
  over between versions.
- Photos: `backend/data/photos/<request id>/`. The app resizes photos to at
  most 2048 px and sends them as JPEG.
- **Postgres:** set `DATABASE_URL=postgresql://user:pass@host/aidflow`. Tables
  are created on startup. To run the tests on it, set
  `AIDFLOW_TEST_DATABASE_URL` to an empty database.
- **Supabase Storage:** set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` to keep
  photos in a private bucket instead of on disk.

## Hosting on Vercel and Supabase

Vercel serves the dashboard and runs the API; Supabase keeps the database and
photos. `vercel.json` and `api/index.py` set it up.

1. **Supabase:** make a project in the East US (North Virginia) region, close to
   where the API runs. Save the database password.
2. **Vercel:** import this repository. Leave the root directory and build
   settings alone. Before deploying, add these environment variables:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | Supabase: Connect, Transaction pooler (port 6543), with the password filled in |
| `SUPABASE_URL` | The project's address, `https://<ref>.supabase.co` |
| `SUPABASE_SECRET_KEY` | Supabase: Project Settings, API Keys, a secret key (`sb_secret_...`) |
| `AIDFLOW_SETUP_CODE` | A long phrase you make up, to create the first coordinator |

3. Deploy, open the address, and create the first coordinator with the setup
   code. Then delete `AIDFLOW_SETUP_CODE`.

Special characters in the database password have to be URL-encoded (`@` is
`%40`), so letters and numbers are easiest. If something is missing, the sign-in
page says what. The secret key can read everything: keep it in Vercel only.

Tables and the private photo bucket are made on the first visit. Tables go in a
schema called `aidflow`, not `public`, which Supabase can publish as a web API.
Email, text and alert settings from `backend/.env.example` go in Vercel too.
Without email, reset a password by running `app.manage reset-password` on your
own computer with `DATABASE_URL` set to the same value.

Before real emergencies depend on it:

- **Supabase's free plan** pauses a project after about a week without use and
  has no automatic backups. The paid plan fixes both. Its backups cover the
  database, not the photos.
- **Vercel's free plan** is for personal, non-commercial use and has a monthly
  request limit. An open dashboard asks for updates every few seconds, so
  several coordinators working all day can reach it.
- The full photo model is too large for Vercel, so a smaller copy with the same
  answers runs there. On your computer, install `torch torchvision onnx
  onnxruntime onnxscript`, run `python -m app.manage convert-model
  resnet50_medic.pth` from `backend/`, and commit the
  `backend/models/resnet50_medic.onnx` it writes. Without that file,
  suggestions use the text rules. In a public repository, anyone can download it.

## Hosting on your own server

`docker-compose.yml` runs AidFlow on one Linux server: the app, Caddy (which
gets and renews an HTTPS certificate by itself), and a daily backup. You need:

- A server with Docker, at least 1 GB of memory (3 GB with the photo model),
  and ports 80 and 443 open. Any provider's small virtual server works.
- A domain or subdomain with an A record pointing at the server's address.

On the server:

```bash
git clone https://github.com/kazutoKirigaya05/aidflowwsss.git && cd aidflowwsss
```

```bash
./deploy/setup.sh aidflow.example.org
```

That writes `.env` with fresh secrets. Fill in its `TWILIO_*` and `SMTP_*`
values, then start everything:

```bash
docker compose up -d --build
```

Create the first coordinator, then check the setup:

```bash
docker compose exec app python -m app.manage create-coordinator --email you@example.org --name "Your Name"
```

```bash
docker compose exec app python -m app.manage check --email you@example.org --phone 317-555-0100
```

To update, `git pull` and run `docker compose up -d --build` again. The database
and photos live in the `data` volume, which survives restarts, updates and
`docker compose down`. **`docker compose down -v` deletes it, backups included.**

For the photo model, put its weights in `backend/models/`, set `PHOTO_MODEL=1`
in `.env` and rebuild. Run one app container only: SQLite and the limits below
rely on it.

**Backups.** The `backup` service copies the database and photos when it starts
and then daily, keeping 14 database copies in the `backups` volume. That volume
is on the same server, so also fill in the off-site part of `.env`: it copies
the backups to any S3-compatible storage every hour. They hold names, addresses
and medical details, so keep that storage private. To restore (newest shown
last in the list):

```bash
docker compose exec backup ls /backups
```

```bash
docker compose stop app backup
```

```bash
docker compose run --rm --no-deps backup python -m app.manage restore /backups/FILE_NAME
```

```bash
docker compose up -d
```

The replaced database is kept beside the new one. Try a restore once before you
need it. Without Docker, `python -m app.manage backup --to FOLDER` does the same.

**Limits.** One person can send 6 requests an hour. One internet address can
start 60 guest sessions, send 40 requests and ask for 15 sign-in codes an hour;
a shelter's shared Wi-Fi counts as one address, so raise
`AIDFLOW_LIMIT_SCALE` for a big event. Sign-in texts stop at 500 a day in total
and only go to +1 numbers. Every limit is in `backend/app/limits.py` or `.env`.
Set a spending alert in Twilio too.

## Before going live

- `manage check` shows nothing to fix, and the test email and text arrived.
- Off-site backups are on, and you've tried a restore.
- Every coordinator has clicked "Turn on alerts" and heard the sound.
- The app's Release `AIDFLOW_API_BASE_URL` is your https address.
- Keep `.env` private: its coordinator key can call every `/v1/coordinator/*`
  endpoint. Nothing else needs it; remove it if no scripts use those endpoints.
- Sign in with Apple (only on `WelcomeView`, which the app doesn't show by
  default) needs the "Sign in with Apple" capability and your team in Xcode.

## Credits

- **Sign-in and Register Shelter photo** (`dashboard/src/assets/community-volunteers.jpg`):
  "Volunteers assist with flood cleanup in Minnesota", St. Clair, MN,
  September 29, 2010. Photo by Patsy Lynch, FEMA. Public domain (a work of
  the US federal government). Source:
  https://commons.wikimedia.org/wiki/File:FEMA_-_45461_-_Volunteers_assist_with_flood_cleanup_in_Minnesota.jpg
  Resized to 1600 px wide for the web.
