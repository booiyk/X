-- Pembersihan media dengan klaim permanen dan penjagaan referensi lintas perangkat.
-- Verifikasi dahulu di development/test; tidak mengubah data atau definisi admin lama.
begin;

do $$
begin
  if to_regclass('public.products') is null or to_regclass('public.archive') is null
    or to_regclass('public.site') is null or to_regclass('storage.objects') is null
    or to_regprocedure('public.is_admin()') is null then
    raise exception 'skema awal X belum tersedia untuk pembersihan media';
  end if;
end;
$$;

-- ===== Pembersihan media atomik =====
create table if not exists public.media_cleanup_claims (
  path text primary key,
  claimed_at timestamptz not null default clock_timestamp()
);
alter table public.media_cleanup_claims enable row level security;
revoke all on public.media_cleanup_claims from public, anon, authenticated;

-- Semua host diperiksa secara konservatif agar alias URL tidak melewati penjagaan.
create or replace function public.media_url_path(p_value text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_url text;
  v_raw text;
  v_bytes bytea := ''::bytea;
  v_part text;
  v_parts text[] := array[]::text[];
  v_pos integer := 1;
begin
  if p_value is null then return null; end if;
  v_url := btrim(regexp_replace(replace(p_value,E'\\','/'),'[[:cntrl:]]','','g'));
  if v_url !~* '(^[a-z][a-z0-9+.-]*:|^/|storage|%2f)' then return null; end if;
  v_raw := v_url;
  while v_pos <= char_length(v_raw) loop
    if substr(v_raw,v_pos,1) = '%' then
      if substr(v_raw,v_pos + 1,2) !~ '^[0-9a-fA-F]{2}$' then
        raise exception 'URL media tidak valid. Unggah ulang gambar sebelum menyimpan.';
      end if;
      v_bytes := v_bytes || decode(substr(v_raw,v_pos + 1,2),'hex');
      v_pos := v_pos + 3;
    else
      v_bytes := v_bytes || convert_to(substr(v_raw,v_pos,1),'UTF8');
      v_pos := v_pos + 1;
    end if;
  end loop;
  v_url := replace(convert_from(v_bytes,'UTF8'),E'\\','/');
  v_raw := regexp_replace(split_part(split_part(v_url,'?',1),'#',1),'^[a-zA-Z][a-zA-Z0-9+.-]*:','');
  foreach v_part in array string_to_array(v_raw,'/') loop
    if v_part = '..' then
      v_parts := v_parts[1:greatest(coalesce(array_length(v_parts,1),0) - 1,0)];
    elsif v_part <> '' and v_part <> '.' then
      v_parts := array_append(v_parts,v_part);
    end if;
  end loop;
  v_part := substring('/' || array_to_string(v_parts,'/') from
    '/storage/v1/(?:object/(?:public|sign|authenticated)|render/image/(?:public|sign|authenticated))/media/(.+)$');
  if v_part is null and v_url ~* '(/|%2f)storage(/|%2f)v1(/|%2f)' then
    raise exception 'URL media tidak dapat dipastikan. Gunakan URL Storage langsung sebelum menyimpan.';
  end if;
  return v_part;
exception when character_not_in_repertoire or untranslatable_character then
  raise exception 'URL media tidak valid. Unggah ulang gambar sebelum menyimpan.';
end;
$$;

create or replace function public.media_reference_paths(p_img text, p_data jsonb)
returns setof text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_images jsonb;
  v_value jsonb;
  v_path text;
begin
  if p_img is not null and left(p_img,1) = '[' then
    begin v_images := p_img::jsonb;
    exception when invalid_text_representation then v_images := '[]'::jsonb;
    end;
    if jsonb_typeof(v_images) = 'array' then
      for v_value in select value from jsonb_array_elements(v_images) loop
        if jsonb_typeof(v_value) = 'string' then
          v_path := public.media_url_path(v_value #>> '{}');
          if v_path is not null then return next v_path; end if;
        end if;
      end loop;
    end if;
  elsif p_img is not null then
    v_path := public.media_url_path(p_img);
    if v_path is not null then return next v_path; end if;
  end if;
  if p_data is not null then
    for v_value in select value from jsonb_path_query(p_data,'$.** ? (@.type() == "string")') as entry(value) loop
      v_path := public.media_url_path(v_value #>> '{}');
      if v_path is not null then return next v_path; end if;
    end loop;
  end if;
  return;
end;
$$;

create or replace function public.media_reference_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('public.media_cleanup',0));
  return null;
end;
$$;

create or replace function public.media_reference_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_path text;
begin
  if tg_table_name = 'site' then
    for v_path in select public.media_reference_paths(null,new.data) loop
      if exists(select 1 from public.media_cleanup_claims where path = v_path) then
        raise exception 'Media sudah dijadwalkan untuk dihapus. Unggah ulang gambar sebelum menyimpan.';
      end if;
    end loop;
  else
    for v_path in select public.media_reference_paths(new.img,null) loop
      if exists(select 1 from public.media_cleanup_claims where path = v_path) then
        raise exception 'Media sudah dijadwalkan untuk dihapus. Unggah ulang gambar sebelum menyimpan.';
      end if;
    end loop;
  end if;
  return new;
end;
$$;

drop trigger if exists media_reference_lock on public.products;
create trigger media_reference_lock before insert or update or delete on public.products
  for each statement execute function public.media_reference_lock();
drop trigger if exists media_reference_guard on public.products;
create trigger media_reference_guard before insert or update on public.products
  for each row execute function public.media_reference_guard();
drop trigger if exists media_reference_lock on public.archive;
create trigger media_reference_lock before insert or update or delete on public.archive
  for each statement execute function public.media_reference_lock();
drop trigger if exists media_reference_guard on public.archive;
create trigger media_reference_guard before insert or update on public.archive
  for each row execute function public.media_reference_guard();
drop trigger if exists media_reference_lock on public.site;
create trigger media_reference_lock before insert or update or delete on public.site
  for each statement execute function public.media_reference_lock();
drop trigger if exists media_reference_guard on public.site;
create trigger media_reference_guard before insert or update on public.site
  for each row execute function public.media_reference_guard();

-- Kunci yang sama juga mencegah upload/rename melewati klaim yang sedang dibuat.
create or replace function public.media_storage_allowed(p_bucket text, p_path text, p_delete boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claimed boolean;
begin
  if p_bucket is distinct from 'media' then return true; end if;
  if p_path is null or p_delete is null or not public.is_admin() then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('public.media_cleanup',0));
  select exists(select 1 from public.media_cleanup_claims where path = p_path) into v_claimed;
  return case when p_delete then v_claimed else not v_claimed end;
end;
$$;
revoke all on function public.media_storage_allowed(text,text,boolean) from public;
grant execute on function public.media_storage_allowed(text,text,boolean) to anon, authenticated;

drop policy if exists "media cleanup insert guard" on storage.objects;
create policy "media cleanup insert guard" on storage.objects as restrictive for insert
  with check (public.media_storage_allowed(bucket_id,name,false));
drop policy if exists "media cleanup update guard" on storage.objects;
create policy "media cleanup update guard" on storage.objects as restrictive for update
  using (public.media_storage_allowed(bucket_id,name,false))
  with check (public.media_storage_allowed(bucket_id,name,false));
drop policy if exists "media cleanup delete guard" on storage.objects;
create policy "media cleanup delete guard" on storage.objects as restrictive for delete
  using (public.media_storage_allowed(bucket_id,name,true));

create or replace function public.admin_claim_media_cleanup(p_paths text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_path text;
  v_claimed text[] := array[]::text[];
  v_retained text[] := array[]::text[];
begin
  if not public.is_admin() then raise exception 'akses admin diperlukan'; end if;
  if p_paths is null or cardinality(p_paths) > 100
    or coalesce(array_ndims(p_paths),1) <> 1
    or exists(select 1 from unnest(p_paths) as entry(path) where path is null) then
    raise exception 'daftar media tidak valid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('public.media_cleanup',0));
  for v_path in select distinct path from unnest(p_paths) as entry(path) loop
    if char_length(v_path) > 512 or v_path !~ '^[A-Za-z0-9][A-Za-z0-9._-]*$'
      or v_path in (
        '1792365496325-_Pngtree_black_t_shirt_mockup_hanging_13020093.png',
        '1792365511831-_Pngtree_white_t_shirt_mockup_realistic_13020297.png',
        '1792847313631-465837.mp4'
      )
      or exists(select 1 from public.products as p
        cross join lateral public.media_reference_paths(p.img,null) as ref(path) where ref.path = v_path)
      or exists(select 1 from public.archive as a
        cross join lateral public.media_reference_paths(a.img,null) as ref(path) where ref.path = v_path)
      or exists(select 1 from public.site as s
        cross join lateral public.media_reference_paths(null,s.data) as ref(path) where ref.path = v_path) then
      v_retained := array_append(v_retained,v_path);
    elsif exists(select 1 from storage.objects where bucket_id = 'media' and name = v_path) then
      insert into public.media_cleanup_claims(path) values(v_path) on conflict(path) do nothing;
      v_claimed := array_append(v_claimed,v_path);
    end if;
  end loop;
  return jsonb_build_object('claimed',v_claimed,'retained',v_retained);
end;
$$;
revoke all on function public.admin_claim_media_cleanup(text[]) from public, anon;
grant execute on function public.admin_claim_media_cleanup(text[]) to authenticated;
revoke all on function public.media_url_path(text) from public, anon, authenticated;
revoke all on function public.media_reference_paths(text,jsonb) from public, anon, authenticated;
revoke all on function public.media_reference_lock() from public, anon, authenticated;
revoke all on function public.media_reference_guard() from public, anon, authenticated;
-- ===== Akhir pembersihan media atomik =====

notify pgrst, 'reload schema';
commit;
