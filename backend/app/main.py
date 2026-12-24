"""AidFlow API.

Run with `./run.sh`, then open http://localhost:8000/docs for every endpoint.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import DEFAULT_SECRET, settings
from .db import SessionLocal, init_db
from .photos import in_bucket
from .routes import auth, coordinator, dashboard, me, requests

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")


@asynccontextmanager
async def lifespan(_: FastAPI):
    # On Vercel, the first request does this instead; see `ready` below.
    if not settings.serverless:
        startup()
    yield


def startup() -> None:
    if not settings.dev_mode and settings.secret == DEFAULT_SECRET:
        raise RuntimeError(
            "Set AIDFLOW_SECRET to a long random string. It protects sign-in codes. "
            "run.sh and deploy/setup.sh both do this for you."
        )
    init_db()
    if settings.serverless:
        return
    from .triage import refresh_suggestions

    with SessionLocal() as db:
        refresh_suggestions(db)
    from .vision import load_in_background

    load_in_background()
    settings.photo_dir.mkdir(parents=True, exist_ok=True)
    log = logging.getLogger("aidflow")
    if settings.dev_mode:
        log.warning("Dev mode: codes that can't be sent are written to this log. Never use this in production.")
    else:
        if not settings.email_configured:
            log.warning("Email isn't set up (SMTP_*), so Forgot password and email sign-in codes can't be sent.")
        if not settings.sms_configured:
            log.warning("Texts aren't set up (TWILIO_*), so phone sign-in codes and updates can't be sent.")
    if not settings.coordinator_key:
        log.warning("AIDFLOW_COORDINATOR_KEY is not set, so the coordinator endpoints are locked.")


app = FastAPI(
    lifespan=lifespan,
    title="AidFlow API",
    version="1.0.0",
    description=(
        "Requests for help from the AidFlow app, and the coordinator endpoints the "
        "volunteer dashboard uses to triage them."
    ),
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


started = False


def serverless_problem() -> str:
    """Starts the app once per copy of the function. Returns what's wrong, in
    words the person setting it up can act on, or nothing."""
    global started
    if started:
        return ""
    if settings.database_url.startswith("sqlite"):
        return "AidFlow isn't connected to a database yet. Add DATABASE_URL in Vercel, then redeploy."
    if not in_bucket():
        return "AidFlow has nowhere to keep photos yet. Add SUPABASE_URL and SUPABASE_SECRET_KEY in Vercel, then redeploy."
    try:
        startup()
    except Exception:
        logging.getLogger("aidflow").exception("Couldn't start")
        return "AidFlow can't reach its database right now. If this is a new setup, check DATABASE_URL in Vercel."
    started = True
    return ""


if settings.serverless:

    @app.middleware("http")
    async def ready(request: Request, call_next):
        problem = await run_in_threadpool(serverless_problem)
        return JSONResponse({"detail": problem}, status_code=503) if problem else await call_next(request)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    """One readable sentence in `detail`, which the app shows as is; the field
    errors stay alongside for the dashboard."""
    first = exc.errors()[0] if exc.errors() else {}
    field = ".".join(str(p) for p in first.get("loc", [])[1:]) or "request"
    return JSONResponse(
        status_code=422,
        content={"detail": f"Check {field}: {first.get('msg', 'invalid value')}.", "errors": exc.errors()},
    )


@app.get("/health", tags=["meta"])
def health() -> dict:
    return {"ok": True}


app.include_router(auth.router)
app.include_router(me.router)
app.include_router(requests.router)
app.include_router(coordinator.router)
app.include_router(dashboard.public)
app.include_router(dashboard.router)


# MARK: - Coordinator dashboard
#
# The built React app (dashboard/dist) is served from here, so one server runs
# everything. Unknown paths fall back to index.html for client-side routing;
# /v1 and /docs stay the API's.

from pathlib import Path  # noqa: E402

from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

DASHBOARD_DIST = Path(__file__).resolve().parents[2] / "dashboard" / "dist"

if (DASHBOARD_DIST / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=DASHBOARD_DIST / "assets"), name="dashboard-assets")

    @app.get("/{path:path}", include_in_schema=False)
    def dashboard(path: str):
        if path.startswith(("v1/", "docs", "openapi.json", "redoc")):
            return JSONResponse({"detail": "Not found."}, status_code=404)
        candidate = (DASHBOARD_DIST / path).resolve()
        if path and DASHBOARD_DIST in candidate.parents and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(DASHBOARD_DIST / "index.html", headers={"Cache-Control": "no-cache"})
