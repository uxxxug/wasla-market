#!/usr/bin/env python3
"""CLM-0737 · RISK-0055: shape check for the two backup secrets, without printing them.

Reads SUPABASE_DB_URL and BACKUP_PASSPHRASE from the environment and reports
EVERY problem at once, so the owner can fix the secret in one edit instead of
discovering each defect in a later stage (pg_dump, guard-target.py, gpg).

It never prints the URL, the user, the password, the host or the passphrase.
It prints only rule names, the port number, the host class and the project ref
(the ref is public: it is in the runbook and in this file).

Rules come from docs/14-runbooks/DB_BACKUP_SECRETS.md §1.1:
  SUPABASE_DB_URL   postgres(ql):// · session pooler port 5432 (6543 refused) ·
                    user in Supavisor form <role>.<ref> on *.pooler.supabase.com
                    (or direct db.<ref>.supabase.co) · ref = production ·
                    never the retired / DR / TEST ref · sslmode not weakened ·
                    database name present · password present.
  BACKUP_PASSPHRASE one line, at least 32 characters.

Exit 0 = shape valid (not a proof that the credentials work: the backup run is).
Exit 1 = at least one rule failed. Exit 2 = a secret is empty.
"""
import os
import sys
from urllib.parse import parse_qs, unquote, urlsplit

PRODUCTION_REF = "ppixaauyqoykrogwdxtv"
FORBIDDEN_REFS = {
    "snlpxywskyqrjattbpgn": "retired production",
    "pvyuhjadrygqqdoczmnd": "DR replacement",
    "obeptvwpvqbduwkahorq": "TEST",
}
MIN_PASSPHRASE = 32
WEAK_SSL = {"disable", "allow", "prefer"}

errors = []
gha = bool(os.environ.get("GITHUB_ACTIONS"))
url = os.environ.get("SUPABASE_DB_URL", "")
phrase = os.environ.get("BACKUP_PASSPHRASE", "")

missing = [n for n, v in (("SUPABASE_DB_URL", url), ("BACKUP_PASSPHRASE", phrase)) if not v]
for n in missing:
    print(f"::error::{n} secret is missing or empty")
if missing:
    sys.exit(2)

if url != url.strip() or "\n" in url:
    errors.append("SUPABASE_DB_URL has leading/trailing whitespace or a newline (paste the URL alone)")
try:
    p = urlsplit(url.strip())
    port = p.port
except ValueError:
    p, port = None, None
    errors.append("SUPABASE_DB_URL is not a parseable URL (or its port is not a number)")

ref = None
if p is not None:
    if gha and p.password:
        print(f"::add-mask::{p.password}")
        print(f"::add-mask::{unquote(p.password)}")
    if p.scheme not in ("postgres", "postgresql"):
        errors.append("SUPABASE_DB_URL scheme must be postgresql:// (or postgres://)")
    host = (p.hostname or "").lower()
    user = unquote(p.username or "")
    if not p.password:
        errors.append("SUPABASE_DB_URL has no password")
    if port is None:
        port = 5432
    if port == 6543:
        errors.append("SUPABASE_DB_URL uses the transaction pooler (6543); a snapshot dump needs the session pooler 5432")
    elif port != 5432:
        errors.append(f"SUPABASE_DB_URL port is {port}; expected 5432 (session pooler)")
    if host.endswith(".pooler.supabase.com"):
        host_class = "supavisor"
        if "." not in user:
            errors.append("SUPABASE_DB_URL user is not in Supavisor form <role>.<project_ref>")
        else:
            ref = user.rsplit(".", 1)[1] or None
    elif host.startswith("db.") and host.endswith(".supabase.co"):
        host_class = "direct"
        ref = host[3:-len(".supabase.co")]
    else:
        host_class = "other"
        errors.append("SUPABASE_DB_URL host is neither <region>.pooler.supabase.com nor db.<ref>.supabase.co")
    lowered = url.lower()
    for bad, label in FORBIDDEN_REFS.items():
        if bad in lowered:
            errors.append(f"SUPABASE_DB_URL names the {label} project; the backup source must be production")
    if ref is not None and ref != PRODUCTION_REF and ref not in FORBIDDEN_REFS:
        errors.append(f"SUPABASE_DB_URL project ref is {ref!r}; expected production {PRODUCTION_REF}")
    if not p.path.strip("/"):
        errors.append("SUPABASE_DB_URL has no database name (expected /postgres)")
    ssl = [v.lower() for v in parse_qs(p.query).get("sslmode", [])]
    if any(v in WEAK_SSL for v in ssl):
        errors.append("SUPABASE_DB_URL weakens TLS (sslmode disable/allow/prefer); use sslmode=require")
    print(f"SUPABASE_DB_URL shape: host class {host_class} · port {port} · project ref {ref if ref else 'unknown'}")

if "\n" in phrase.rstrip("\n") or "\r" in phrase:
    errors.append("BACKUP_PASSPHRASE spans more than one line")
if len(phrase.rstrip("\n")) < MIN_PASSPHRASE:
    errors.append(f"BACKUP_PASSPHRASE is shorter than {MIN_PASSPHRASE} characters")

for e in errors:
    print(f"::error::{e}")
if errors:
    print(f"::error::{len(errors)} shape problem(s). Fix per docs/14-runbooks/DB_BACKUP_SECRETS.md §1.1 and §3 (values are never printed).")
    sys.exit(1)
print("Backup secrets: shape valid (values not printed). Credentials are proven only by the backup itself.")
