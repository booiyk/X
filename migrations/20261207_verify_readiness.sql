-- Pemeriksaan metadata tanpa membaca data pengguna atau menampilkan email admin/isi fungsi.
-- Jalankan setelah migrasi. Semua baris harus ready=true sebelum pengujian development/staging.
-- false juga dapat berarti definisi kustom; tinjau sebelum mengganti fungsi yang terpasang.
-- Pemeriksaan ini tidak membuktikan login, MFA, unggahan, atau checkout layanan Supabase live.
begin read only;
set local search_path = pg_catalog;

with expected_functions(signature,body_hash,definer,volatility,return_type,returns_set) as (
  values
  ('public.orders_insert_guard()','ffc4f2b24868b90a0e688d782a044f7b',true,'v','trigger',false),
  ('public.admin_set_site(text,text)','24bf52e8e39dce2ca6f5e74d62413f43',true,'v','jsonb',false),
  ('public.place_order(uuid,jsonb)','d2f107ce381166b4045976f56fe30283',true,'v','jsonb',false),
  ('public.admin_delete_all(text)','b39e9549bcaf1f0947d4908d37877447',true,'v','bigint',false),
  ('public.admin_record_revision()','65b06b6ea312a3fcaf8b720ae57dbf1a',true,'v','trigger',false),
  ('public.media_url_path(text)','5c767f66c08e041e575e61b9772d4e48',false,'i','text',false),
  ('public.media_reference_paths(text,jsonb)','0412cec8e0f68a5ee1951858c6aa29f9',false,'i','text',true),
  ('public.media_reference_lock()','852fd00de0f60cd483233c37ae457ad0',true,'v','trigger',false),
  ('public.media_reference_guard()','3cdcbbd1141d29a83d2e9baf3980c97c',true,'v','trigger',false),
  ('public.media_storage_allowed(text,text,boolean)','6a0cb092faf3c1e47b8b281331f34189',true,'v','boolean',false),
  ('public.admin_claim_media_cleanup(text[])','13e80f45d919e577ad63bf208acd4e38',true,'v','jsonb',false)
), function_checks as (
  select 'function:' || e.signature as check_name,
    coalesce(md5(p.prosrc)=e.body_hash and p.prosecdef=e.definer
      and p.provolatile::text=e.volatility and p.prorettype=to_regtype(e.return_type)
      and p.proretset=e.returns_set
      and p.proconfig @> array['search_path=""']::text[],false) as ready
  from expected_functions e left join pg_proc p on p.oid=to_regprocedure(e.signature)
), expected_tables(table_name) as (
  values ('public.products'),('public.archive'),('public.site'),('public.orders'),
    ('public.audit_log'),('public.media_cleanup_claims'),('storage.objects')
), table_checks as (
  select 'rls:' || e.table_name as check_name,coalesce(c.relrowsecurity,false) as ready
  from expected_tables e left join pg_class c on c.oid=to_regclass(e.table_name)
), expected_columns(table_name,column_name) as (
  values ('public.products','revision'),('public.archive','revision')
), column_checks as (
  select 'column:' || e.table_name || '.' || e.column_name as check_name,
    coalesce(a.atttypid=to_regtype('uuid') and a.attnotnull
      and a.attidentity='' and a.attgenerated=''
      and pg_get_expr(d.adbin,d.adrelid)='gen_random_uuid()',false) as ready
  from expected_columns e left join pg_attribute a
    on a.attrelid=to_regclass(e.table_name) and a.attname=e.column_name and not a.attisdropped
  left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
), expected_triggers(table_name,trigger_name,function_name,trigger_type) as (
  values
    ('public.orders','orders_insert_guard','public.orders_insert_guard()',7),
    ('public.products','admin_record_revision','public.admin_record_revision()',23),
    ('public.archive','admin_record_revision','public.admin_record_revision()',23),
    ('public.products','media_reference_lock','public.media_reference_lock()',30),
    ('public.products','media_reference_guard','public.media_reference_guard()',23),
    ('public.archive','media_reference_lock','public.media_reference_lock()',30),
    ('public.archive','media_reference_guard','public.media_reference_guard()',23),
    ('public.site','media_reference_lock','public.media_reference_lock()',30),
    ('public.site','media_reference_guard','public.media_reference_guard()',23)
), trigger_checks as (
  select 'trigger:' || e.table_name || '.' || e.trigger_name as check_name,
    coalesce(t.tgfoid=to_regprocedure(e.function_name) and t.tgtype=e.trigger_type
      and t.tgenabled in ('O','A') and t.tgqual is null and t.tgnargs=0
      and t.tgattr=''::int2vector and not t.tgisinternal,false) as ready
  from expected_triggers e left join pg_trigger t
    on t.tgrelid=to_regclass(e.table_name) and t.tgname=e.trigger_name
), expected_permissions(role_name,signature,allowed) as (
  values
    ('anon','public.place_order(uuid,jsonb)',true),
    ('authenticated','public.place_order(uuid,jsonb)',true),
    ('anon','public.admin_set_site(text,text)',false),
    ('authenticated','public.admin_set_site(text,text)',true),
    ('anon','public.admin_delete_all(text)',false),
    ('authenticated','public.admin_delete_all(text)',true),
    ('anon','public.admin_record_revision()',false),
    ('authenticated','public.admin_record_revision()',false),
    ('anon','public.admin_claim_media_cleanup(text[])',false),
    ('authenticated','public.admin_claim_media_cleanup(text[])',true),
    ('anon','public.media_storage_allowed(text,text,boolean)',true),
    ('authenticated','public.media_storage_allowed(text,text,boolean)',true),
    ('anon','public.media_reference_lock()',false),
    ('authenticated','public.media_reference_lock()',false),
    ('anon','public.media_reference_guard()',false),
    ('authenticated','public.media_reference_guard()',false),
    ('anon','public.media_url_path(text)',false),
    ('authenticated','public.media_url_path(text)',false),
    ('anon','public.media_reference_paths(text,jsonb)',false),
    ('authenticated','public.media_reference_paths(text,jsonb)',false)
), permission_checks as (
  select 'execute:' || e.role_name || ':' || e.signature as check_name,
    coalesce(has_function_privilege(to_regrole(e.role_name),to_regprocedure(e.signature),'EXECUTE')=e.allowed,false) as ready
  from expected_permissions e
), expected_public_policies(table_name,policy_name,roles,command,using_expression,check_expression) as (
  values
    ('public.products','baca produk anon',array['anon','authenticated'],'r','(hidden=false)',null),
    ('public.products','baca produk admin',array['authenticated'],'r','public.is_admin()',null),
    ('public.products','admin produk',array['authenticated'],'*','public.is_admin()','public.is_admin()'),
    ('public.archive','baca arsip',array['public'],'r','true',null),
    ('public.archive','admin arsip',array['authenticated'],'*','public.is_admin()','public.is_admin()'),
    ('public.site','baca tampilan',array['public'],'r','true',null),
    ('public.orders','pembeli buat pesanan',array['anon','authenticated'],'a',null,'true'),
    ('public.orders','admin pesanan',array['authenticated'],'*','public.is_admin()','public.is_admin()'),
    ('public.audit_log','audit tulis',array['authenticated'],'a',null,'public.is_admin()'),
    ('public.audit_log','audit baca',array['authenticated'],'r','public.is_admin()',null)
), public_policy_checks as (
  select 'policy:' || e.table_name || '.' || e.policy_name as check_name,
    coalesce(p.polpermissive and p.polcmd::text=e.command
      and array(select case when role_id=0 then 'public' else pg_get_userbyid(role_id)::text end
        from unnest(p.polroles) role_id order by 1)=e.roles
      and regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]','','g') is not distinct from e.using_expression
      and regexp_replace(pg_get_expr(p.polwithcheck,p.polrelid),'[[:space:]]','','g') is not distinct from e.check_expression,false) as ready
  from expected_public_policies e left join pg_policy p
    on p.polrelid=to_regclass(e.table_name) and p.polname=e.policy_name
), unexpected_public_policy_checks as (
  select 'policy:' || e.table_name || '.unexpected_permissive_closed' as check_name,
    to_regclass(e.table_name) is not null and not exists (
      select 1 from pg_policy p where p.polrelid=to_regclass(e.table_name) and p.polpermissive
        and exists(select 1 from unnest(p.polroles) role_id where case when role_id=0 then true
          else pg_has_role(to_regrole('anon'),role_id,'USAGE')
            or pg_has_role(to_regrole('authenticated'),role_id,'USAGE') end)
        and not exists(select 1 from expected_public_policies known
          where known.table_name=e.table_name and known.policy_name=p.polname)
    ) as ready
  from (select distinct table_name from expected_public_policies) e
), expected_policies(policy_name,command,using_expression,check_expression) as (
  values
    ('media cleanup insert guard','a',null,'public.media_storage_allowed(bucket_id,name,false)'),
    ('media cleanup update guard','w','public.media_storage_allowed(bucket_id,name,false)','public.media_storage_allowed(bucket_id,name,false)'),
    ('media cleanup delete guard','d','public.media_storage_allowed(bucket_id,name,true)',null)
), policy_checks as (
  select 'policy:storage.objects.' || e.policy_name as check_name,
    coalesce(not p.polpermissive and p.polcmd::text=e.command and p.polroles=array[0]::oid[]
      and regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]','','g') is not distinct from e.using_expression
      and regexp_replace(pg_get_expr(p.polwithcheck,p.polrelid),'[[:space:]]','','g') is not distinct from e.check_expression,false) as ready
  from expected_policies e left join pg_policy p
    on p.polrelid=to_regclass('storage.objects') and p.polname=e.policy_name
), admin_check as (
  select 'admin:definition_matches' as check_name,
    coalesce(p.prolang=(select oid from pg_language where lanname='sql')
      and p.prokind='f' and p.prosecdef and p.provolatile='s'
      and p.prorettype=to_regtype('boolean') and not p.proretset and p.pronargs=0
      and (p.proconfig is null or p.proconfig=array['search_path=""']::text[]
        or p.proconfig=array['search_path=pg_catalog']::text[])
      -- Hanya template allowlist yang dikenal; definisi kustom lain perlu ditinjau.
      and p.prosrc ~* $admin_body$^[[:space:]]*select[[:space:]]+exists[[:space:]]*\([[:space:]]*select[[:space:]]+1[[:space:]]+from[[:space:]]+auth\.users[[:space:]]+where[[:space:]]+id[[:space:]]*=[[:space:]]*auth\.uid[[:space:]]*\([[:space:]]*\)[[:space:]]+and[[:space:]]+email[[:space:]]*=[[:space:]]*'([^'\\]|'')+'[[:blank:]]*(--[^\r\n]*[\r\n])?[[:space:]]*\)[[:space:]]*;?[[:space:]]*$$admin_body$,false) as ready
  from (select to_regprocedure('public.is_admin()') as oid) expected
  left join pg_proc p on p.oid=expected.oid
), role_checks as (
  select 'role:' || e.role_name || '.rls_enforced' as check_name,
    coalesce(not r.rolsuper and not r.rolbypassrls,false) as ready
  from (values ('anon'),('authenticated')) e(role_name)
  left join pg_roles r on r.rolname=e.role_name
), checks as (
  select * from function_checks union all select * from table_checks
  union all select * from column_checks
  union all select * from trigger_checks union all select * from permission_checks
  union all select * from policy_checks
  union all select * from public_policy_checks union all select * from unexpected_public_policy_checks
  union all select * from admin_check union all select * from role_checks
  union all select 'policy:site_direct_writes_closed',
    to_regclass('public.site') is not null and not exists (
      select 1 from pg_policy where polrelid=to_regclass('public.site')
        and polpermissive and polcmd in ('a','w','d','*')
    )
  union all select 'claims:anon_access_closed',
    coalesce(not has_table_privilege(to_regrole('anon'),to_regclass('public.media_cleanup_claims'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),false)
  union all select 'claims:authenticated_access_closed',
    coalesce(not has_table_privilege(to_regrole('authenticated'),to_regclass('public.media_cleanup_claims'),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),false)
)
select check_name,ready from checks order by check_name;

commit;
