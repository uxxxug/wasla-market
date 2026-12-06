#!/usr/bin/env bash
# M6-18B · CLM-0720 — per-table row count + content checksum of schema `public`.
#
# Usage: table-checksums.sh <db_url> <out.json>
# Output: {"tables": {"<t>": "<rows>"}, "checksums": {"<t>": "<sum>"}} — the same shape
#         snapshot-dump.mjs writes, computed with the same pinned settings
#         (checksum-settings.txt) and the same expression, so the two compare exactly.
# Used on scratch / restored databases only (restore side). It prints nothing per table.
set -euo pipefail
URL="${1:?db url}"; OUT="${2:?out json}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SETS="$(grep -vE '^\s*(#|$)' "$HERE/checksum-settings.txt" | sed 's/^/SET /; s/$/;/')"
SQL="${SETS}
SELECT json_build_object('tables', coalesce(json_object_agg(t, n), '{}'::json), 'checksums', coalesce(json_object_agg(t, s), '{}'::json))
FROM (
  SELECT table_name AS t,
         (xpath('//row/n/text()', x))[1]::text AS n,
         (xpath('//row/s/text()', x))[1]::text AS s
  FROM (
    SELECT table_name,
           query_to_xml(format('SELECT count(*)::bigint AS n, coalesce(sum((''x'' || left(md5(wasla_ck_row::text), 15))::bit(60)::bigint), 0)::text AS s FROM public.%I AS wasla_ck_row', table_name), false, false, '') AS x
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  ) q
) z;"
psql "$URL" -At -q -v ON_ERROR_STOP=1 <<< "$SQL" > "$OUT"
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert set(d["tables"])==set(d["checksums"]) and None not in d["tables"].values() and None not in d["checksums"].values()' "$OUT"
