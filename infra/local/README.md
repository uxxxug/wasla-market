# infra/local — الاستضافةُ المحلّيّةُ لـWASLA Market (CLM-0791)

الوثيقةُ المرجعيّة: [`docs/08-infrastructure/LOCAL_HOSTING.md`](../../docs/08-infrastructure/LOCAL_HOSTING.md).
والبرهانُ الآليُّ: `scripts/local/stack-smoke.sh` (سيرُ العملِ `local-stack.yml`).

| الملفّ | الدور |
|---|---|
| `compose.yaml` | postgres (ببصمةٍ) · migrate (مرّةً) · marketplace · search · delivery · customers (ملفُّ `core-identity`) · edge (Caddy ببصمةٍ) · backup (ملفُّ `backup`) |
| `Caddyfile` | بادئاتُ `infra/render/app-rewrites.json` للخدماتِ النشطةِ وحدَها |
| `postgres/10-app-role.sh` | دورُ `wasla_app` بلا SUPERUSER/CREATEDB/CREATEROLE/BYPASSRLS · `pg_trgm` من المشرف |
| `postgres/backup.sh` | `pg_dump -Fc` + sha256 + `pg_restore --list` |
| `restore-drill.sh` | استعادةٌ في حاويةٍ `--network none` ومقارنةُ بصمةِ المحتوى |
| `market.env.example` | قالبُ المتغيّرات — `market.env` نفسُه لا يُتتبَّع |

```bash
cd infra/local
install -d -m 0750 -g 70 secrets            # 70 = postgres في صورةِ alpine
openssl rand -hex 24 > secrets/pg_admin_password
openssl rand -hex 24 > secrets/pg_app_password
chgrp 70 secrets/*; chmod 0640 secrets/*
cp market.env.example market.env; chmod 0600 market.env   # ثمَّ املأه
export WASLA_MARKET_IMAGE=<وسمٌ@sha256 من image-supply-chain> WASLA_SITE_ADDRESS=<النطاق>
docker compose up -d --wait edge
docker compose --profile backup run --rm backup            # نسخةٌ في ./backups (أو WASLA_BACKUP_DIR)
EXPECT_FP=<بصمةُ المصدر> bash restore-drill.sh backups/<ملف>.dump
```

**ما لا يُدَّعى:** لا READY FOR LOCAL DEPLOYMENT — لا مواصفاتِ خادمٍ ولا تشغيلَ مُثبَتاً عليه بعدُ؛
والنقلُ خارجَ الموقعِ ومزوّدُه ومدّةُ الاحتفاظِ قرارُ المالك.
