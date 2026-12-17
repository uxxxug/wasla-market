-- بصمةُ المحتوى: عددُ الصفوفِ و md5 لكلِّ جدولٍ (مرتّبٌ بالنصِّ الكامل للصف)
do $$ declare r record; n bigint; h text; begin
  create temp table fp(t text, n bigint, h text);
  for r in select tablename from pg_tables where schemaname='public' order by 1 loop
    execute format('select count(*), coalesce(md5(string_agg(x::text, ''|'' order by x::text)),''-'') from %I x', r.tablename) into n, h;
    insert into fp values (r.tablename, n, h);
  end loop; end $$;
select md5(string_agg(t||':'||n||':'||h, ',' order by t)) as db_fp, sum(n) as rows, count(*) as tables from fp;
