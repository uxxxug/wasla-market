#!/bin/sh
# دورُ التطبيقِ: يدخلُ ويهاجرُ في public فقط — لا SUPERUSER ولا CREATEDB ولا CREATEROLE
# ولا BYPASSRLS. يُنفَّذُ مرّةً عند تهيئةِ مجلّدِ بياناتٍ فارغٍ (docker-entrypoint-initdb.d).
set -eu
APP_PW="$(cat "${WASLA_APP_PASSWORD_FILE:?}")"
[ -n "$APP_PW" ] || { echo "10-app-role: كلمةُ مرورِ دورِ التطبيقِ فارغةٌ" >&2; exit 1; }
psql -v ON_ERROR_STOP=1 -v app_pw="$APP_PW" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
CREATE ROLE wasla_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 40 PASSWORD :'app_pw';
REVOKE ALL ON DATABASE wasla_market FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE wasla_market TO wasla_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO wasla_app;
-- امتدادٌ تطلبُه هجرةُ search؛ يُنشِئُه المشرفُ هنا كي لا يُمنَحَ دورُ التطبيقِ CREATE على القاعدة.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SQL
