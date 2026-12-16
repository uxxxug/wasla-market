# Dockerfile — صورةٌ واحدةٌ عامّةٌ لكلِّ خدمةٍ ورُبوتٍ قابلٍ للتشغيل. (M2-01)
#
# ── العيبُ المقيسُ الذي عولِجَ هنا ─────────────────────────────────────────
# لم يكنْ للمستودعِ صورةٌ **قابلةٌ للبناءِ** أصلاً: المحاولةُ السابقةُ (PR #205)
# كانتْ تنسخُ `services/*/dist` بنجومٍ، والخدماتُ لا تعملُ من `dist`: أمرُ
# `start` فيها كلِّها هوَ `node --import tsx src/…`، وصادراتُ حِزَمِ العملِ
# تُشيرُ إلى `src/*.ts`. فصورةٌ بلا مصدرٍ ولا `tsx` لا تُقلِعُ، وبناءٌ لم
# يُشغَّلْ في CI مرّةً ليسَ إثباتاً بل نصٌّ.
#
# ── قراراتٌ مُلزِمةٌ (يفرضُها الفحصُ 19) ───────────────────────────────────
#   • الأساسُ مُثبَّتٌ بالبصمةِ (digest) لا بالوسمِ وحدَه: وسمٌ متحرّكٌ يجعلُ
#     «نفسَ البناءِ» شيئَينِ مختلفَينِ بينَ يومَينِ.
#   • رقمُ نسخةِ العقدةِ = `NODE_VERSION` في `.github/workflows/ci.yml`
#     حرفاً بحرفٍ: ما يُختبَرُ هوَ ما يُشحَنُ، ومصدرُ الحقيقةِ واحدٌ.
#   • لا نسخةَ pnpm مكتوبةً هنا: `corepack` يستنبطُها من `packageManager`
#     في `package.json` — مصدرٌ واحدٌ لا نسختانِ تفترقانِ بصمتٍ.
#   • المستخدمُ النهائيُّ غيرُ جِذرٍ (`node`)، والطبقةُ الأخيرةُ هيَ التي
#     تحملُ `USER`: جِذرٌ في صورةِ خدمةٍ عيبٌ أمنيٌّ لا تفصيلُ ذوقٍ.
#   • مديرُ الحِزَمِ **لا يُشحَنُ**: `corepack`/`pnpm` في طبقةِ البناءِ وحدَها،
#     والمدخلُ يُقلِعُ بـ`node` مباشرةً. أوّلُ مسحٍ حقيقيٍّ قاسَ 49 ثغرةً
#     HIGH/CRITICAL قابلةً للإصلاحِ **كلُّها من ذاكرةِ `corepack`** المنسوخةِ
#     إلى التشغيلِ (pnpm · pacote · sigstore · tar · ip-address · glob …)،
#     ولا حاجةَ لمديرِ حِزَمٍ في صورةِ خدمةٍ: أداةٌ زائدةٌ = سطحُ هجومٍ زائدٌ.
#   • التشغيلُ من مُخرَجٍ مُترجَمٍ (M2-02): طبقةُ البناءِ تُترجِمُ حِزَمَ العملِ
#     (`tsc` → `dist/`) ثمَّ تحذفُ كلَّ `node_modules` وتُعيدُ التثبيتَ **إنتاجاً
#     فقط** من المخزنِ نفسِهِ (`--prod --offline`). فلا `tsx` ولا `esbuild` ولا
#     `vite`/`vitest` في الصورةِ، والمدخلُ يُقلِعُ بـ`start:runtime`
#     (`node --conditions=wasla-runtime dist/…`). كانَ `tsx` شرطَ تشغيلٍ
#     (RISK-0043/0047) فشُحِنَ رسمُ التطويرِ كلُّه مع 26 استثناءَ ثغراتٍ لـesbuild.
#     `pnpm install --prod` فوقَ تثبيتٍ كاملٍ **لا يكفي**: قِيسَ محلّياً أنّهُ يفكُّ
#     الروابطَ ويُبقي esbuild/tsx في `node_modules/.pnpm` حيثُ يراها Trivy.
#
# المرجع: docs/08-infrastructure/CONTAINER_IMAGES.md · ADR-033 · docs/12-testing/M2-01_GATE.md

FROM node:26.15.0-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS base

# يُمرِّرُهُ `build-image.sh` من زمنِ الالتزامِ لا من ساعةِ الجدارِ. ويُعلَنُ هنا
# لأنَّ وسيطَ بناءٍ غيرَ مُعلَنٍ **يُتجاهَلُ بتحذيرٍ** — فيُقرأُ «مُثبَّتٌ» وهوَ مُهمَلٌ.
ARG SOURCE_DATE_EPOCH=0

ENV CI=1 \
    SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH}
WORKDIR /app

# ترقيةُ حِزَمِ النظامِ فوقَ الأساسِ المُثبَّتِ بالبصمةِ. البصمةُ تُثبِّتُ **ما**
# يُبنى عليهِ، وهيَ لا تُصلِحُ ثغرةً نُشِرَ ترقيعُها بعدَ خَتمِ الصورةِ الأساسِ:
# أوّلُ مسحٍ حقيقيٍّ (الشوطُ 35145160740) قاسَ 17 ثغرةً HIGH/CRITICAL **لها
# إصلاحٌ منشورٌ** في openssl (libcrypto3/libssl3) و`musl` و`zlib`. فالترقيةُ
# هنا علاجُ السببِ، وتعطيلُ البوّابةِ كانَ سيكونُ إخفاءَهُ.
# الحدُّ المُعلَنُ: هذا يجعلُ الصورةَ تابعةً لزمنِ البناءِ في مستودعِ alpine —
# فالتكرارُ مضمونٌ داخلَ الشوطِ الواحدِ (وهوَ ما يقيسُهُ compare-sbom) لا بينَ
# شهرَينِ. المقايضةُ مقصودةٌ: أمنٌ مُقاسٌ مقابلَ تكرارٍ مُطلَقٍ غيرِ مُقاسٍ.
RUN apk upgrade --no-cache

# ── طبقةُ التبعيّاتِ والمصدرِ ──────────────────────────────────────────────
# `COPY . .` مقصودٌ: الترجمةُ تحتاجُ المصدرَ كلَّه، و`.dockerignore` هوَ ما يمنعُ
# دخولَ `node_modules` و`dist` و`.git` والأسرارِ إلى السياقِ.
FROM base AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_HOME=/corepack
# Node >=25 no longer bundles corepack: the pinned release is installed in the
# build layer only (the runtime layer never sees npm or corepack). CLM-0754.
RUN npm install -g corepack@0.37.0
RUN corepack enable
COPY . .
RUN corepack install \
 && pnpm install --frozen-lockfile
# الترجمةُ: كلُّ حزمةٍ تحتَ packages/ services/ bots/ لها `build` (يفرضُهُ البابُ 11).
# تطبيقاتُ الواجهةِ (apps/) تُبنى وتُنشَرُ خارجَ هذهِ الصورةِ، فلا تُبنى هنا.
RUN pnpm -r --filter "./packages/**" --filter "./services/**" --filter "./bots/**" build \
 && find packages services bots -path '*/dist/*' -type d -name __tests__ -prune -exec rm -rf {} +
# إعادةُ تثبيتٍ إنتاجاً فقط من المخزنِ نفسِهِ — لا شبكةَ، والقفلُ نفسُهُ.
RUN find . -name node_modules -type d -prune -exec rm -rf {} + \
 && pnpm install --prod --frozen-lockfile --offline \
 && pnpm store prune

# ── طبقةُ التشغيلِ ────────────────────────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production \
    WASLA_START_SCRIPT=start:runtime

# `npm` المُرفَقُ بصورةِ node يُحذَفُ من طبقةِ التشغيلِ. الشوطُ 35151578239 قاسَ
# 20 ثغرةً HIGH/CRITICAL لها إصلاحٌ منشورٌ **كلَّها من حِزَمِ npm المُجمَّعةِ**
# (tar · pacote · sigstore · glob · minimatch · brace-expansion · cross-spawn ·
# ip-address)، ولا سطرَ في هذهِ الصورةِ يستدعي `npm` أو `npx` وقتَ التشغيلِ:
# المدخلُ يُقلِعُ بـ`node` مباشرةً وقد سبقَ إخراجُ `corepack`/`pnpm` إلى طبقةِ
# البناءِ. أداةٌ لا تُستدعى = سطحُ هجومٍ بلا مقابلٍ، وحذفُها علاجُ السببِ لا
# إسكاتُ البوّابةِ. (طبقةُ البناءِ تُبقيها: بعضُ نصوصِ التثبيتِ تستدعيها.)
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY --from=build --chown=node:node /app /app
USER node
ENTRYPOINT ["/app/scripts/container/entrypoint.sh"]
