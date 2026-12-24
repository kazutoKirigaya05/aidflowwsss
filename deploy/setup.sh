#!/bin/sh
# Writes .env for docker compose, with fresh secrets. Usage:
#   ./deploy/setup.sh aidflow.example.org
set -e
cd "$(dirname "$0")/.."
DOMAIN=$1
if [ -z "$DOMAIN" ]; then
  echo "Which domain will AidFlow use? For example: ./deploy/setup.sh aidflow.example.org" >&2
  exit 1
fi
if [ -e .env ]; then
  echo ".env already exists, so nothing was changed. Edit it, or move it away and run this again." >&2
  exit 1
fi
random() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
umask 077
{
  echo "# Docker setup for AidFlow. Keep this file private, and keep a copy somewhere safe."
  echo "# Put values that contain \$ or spaces in 'single quotes'."
  echo
  echo "AIDFLOW_DOMAIN=$DOMAIN"
  sed -e "s|^AIDFLOW_COORDINATOR_KEY=.*|AIDFLOW_COORDINATOR_KEY=$(random)|" \
      -e "s|^AIDFLOW_SECRET=.*|AIDFLOW_SECRET=$(random)|" \
      -e '/^# Copy to .env/d' -e '/^# Database\. SQLite/,/^# DATABASE_URL=sqlite/d' \
      -e '/^# AIDFLOW_PHOTO_DIR/d' backend/.env.example
  cat <<'EOF'

# Backups. How many daily copies to keep on this server:
# BACKUPS_TO_KEEP=14
# To also copy them somewhere else every hour, uncomment and fill these in. This
# example is for any S3-compatible storage (Backblaze B2, Cloudflare R2, AWS).
# COMPOSE_PROFILES=offsite
# OFFSITE_PATH=your-bucket/aidflow
# RCLONE_CONFIG_OFFSITE_TYPE=s3
# RCLONE_CONFIG_OFFSITE_PROVIDER=Other
# RCLONE_CONFIG_OFFSITE_ENDPOINT=
# RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=
# RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=

# 1 = include the photo damage model (about 1 GB more). Needs its weights in
# backend/models/. Rebuild after changing it.
PHOTO_MODEL=0
EOF
} > .env
echo "Wrote .env for $DOMAIN. Next: fill in the SMTP_ and TWILIO_ values in it, then run"
echo "  docker compose up -d --build"
