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
works from a browser on the computer running the server (http://localhost:8000):
the server checks the connection's own address, and refuses requests that came
through a proxy. Once the first account exists, setup closes for good and
coordinators add each other from the menu under their name.

On a server you can't open a browser on, create the first coordinator from its
terminal instead:

```bash
cd backend && .venv/bin/python -m app.manage create-coordinator --email you@example.org --name "Your Name"
```

Passwords are hashed with PBKDF2-SHA256; five wrong tries lock an email out
for 15 minutes; Forgot password emails a reset code (shown on screen in dev
mode when no email is set up).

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
  words (skipping negations like "no injuries"). Used alone when there's no
  photo or no model, shown as "Rules suggest".

How they combine, in `severity_from_damage` and `apply_suggestion`: severe
damage suggests S2, raised to S1 when the description says a life may be at
risk (chest pain, trapped, on the roof, water rising, and so on); mild suggests
S3; little or none suggests S4. Then the more urgent of that and the text rules
wins, so a calm photo never talks down an urgent description. The queue sorts
by the coordinator's severity, then the suggestion, then time waiting.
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

## Signing in

There are no passwords. Sign up, sign in and changing your phone number all
work by texting a 6-digit code (or emailing one, from "Use email instead").
Verifying a code finds the account for that number, or creates it.
"Get help without an account" gives the person a guest session. If they later
sign in, their requests move to the account.

With no text provider set up and `AIDFLOW_DEV_MODE=1` (the `.env` default),
codes are written to the server log and shown on the app's code screen under
"Development server". To send real texts, set `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN` and `TWILIO_FROM` in `.env`. For email codes, set the
`SMTP_*` values. **Set `AIDFLOW_DEV_MODE=0` before real people use it.**

The same Twilio settings also text requesters when a coordinator moves their
request to Assigned, Help on the way or Done, if they left "Text updates" on.

## Coordinator API

The dashboard uses `/v1/dashboard/*` (sign-in, queue, review, triage, teams,
coverage, operations, shelters; see http://localhost:8000/docs) with a
coordinator's session token. Scripts and other tools can use the older
`/v1/coordinator/*` calls below, sending
`Authorization: Bearer <AIDFLOW_COORDINATOR_KEY>` (the key in `backend/.env`).
CORS is open by default (`AIDFLOW_CORS_ORIGINS=*`). Narrow it before going live.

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
- **Postgres:** `pip install "psycopg[binary]"` and set
  `DATABASE_URL=postgresql+psycopg://user:pass@host/aidflow`. Tables are
  created on startup.

## Before going live

- `AIDFLOW_DEV_MODE=0`, with Twilio set up.
- Serve over https (any host that runs Python, behind TLS) and set the app's
  Release `AIDFLOW_API_BASE_URL` to that address.
- Postgres instead of SQLite, and photos on durable storage. `app/photos.py`
  is the one file to change for S3.
- Narrow `AIDFLOW_CORS_ORIGINS` to the dashboard's origin.
- Keep `backend/.env` private: its coordinator key can call every
  `/v1/coordinator/*` endpoint. Nothing else needs it; remove it from `.env`
  if no scripts use those endpoints.
- Sign in with Apple (only on `WelcomeView`, which the app doesn't show by
  default) needs the "Sign in with Apple" capability and your team in Xcode.

## Credits

- **Sign-in and Register Shelter photo** (`dashboard/src/assets/community-volunteers.jpg`):
  "Volunteers assist with flood cleanup in Minnesota", St. Clair, MN,
  September 29, 2010. Photo by Patsy Lynch, FEMA. Public domain (a work of
  the US federal government). Source:
  https://commons.wikimedia.org/wiki/File:FEMA_-_45461_-_Volunteers_assist_with_flood_cleanup_in_Minnesota.jpg
  Resized to 1600 px wide for the web.
