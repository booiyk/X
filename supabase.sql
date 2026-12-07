-- Héritiers du Vide — skema + keamanan Supabase
-- CARA PAKAI: jalankan file ini SEKALI di Supabase Dashboard → SQL Editor → New query → Run.
-- Dapat dijalankan ulang; verifikasi dahulu pada database development/test.
--
-- ⚠️ LANGKAH WAJIB SEBELUM RUN: ganti ADMIN_EMAIL di bawah dengan email login admin
-- Supabase Anda (akun di Authentication → Users). Kalau email ini salah, akun admin
-- TIDAK BISA menyimpan apa pun dari dashboard (toko tetap bisa dibaca pengunjung).
-- Perbaiki dengan menjalankan ulang file ini dengan email yang benar.
-- Juga pastikan "Allow new users to sign up" MATI di Authentication → Sign In /
-- Providers (jangan dihidupkan untuk toko ini), dan aktifkan MFA untuk
-- akun admin (Authentication → Users → akun admin → Factors).
--
-- Perubahan dari versi sebelumnya (27 Nov 2026, perbaikan bug hunt):
-- 1. "Admin" bukan lagi sembarang akun login: hanya akun dengan email di bawah.
-- 2. Produk yang disembunyikan tidak lagi bisa dibaca pengunjung lewat API.
-- 3. Pesanan palsu dibatasi server: status selalu dipaksa 'baru', waktu selalu
--    dari server, total/ongkir tidak boleh negatif, nomor pesanan harus unik.
-- 4. Upload file hanya gambar/video dan hanya oleh admin; file yang dihapus dari
--    produk ikut dihapus dari storage oleh aplikasi.
-- 5. Tabel audit_log: mencatat aksi "hapus semua" dari dashboard.
--
-- Perubahan 28 Nov 2026 (perbaikan audit bug, ronde 3):
-- 6. Trigger pesanan kini memvalidasi items dan menghitung ulang total dari
--    harga produk di DB; ongkir hanya 25000/60000; rate limit 20 pesanan/menit.
-- 7. Kebijakan "baca produk admin" dan "audit tulis" kini hanya untuk admin
--    (sebelumnya semua akun login); products punya CHECK harga >= 0 dan nama
--    tidak kosong.
-- 8. Upload media kini juga memeriksa ekstensi file (selain mimetype).
--
-- Perubahan 7 Desember 2026:
-- 9. RPC place_order: UUID/hash tetap untuk konfirmasi ulang tanpa duplikasi.
-- 10. Nomor/kontak/alamat wajib; nama dan harga item berasal dari products.
-- 11. RPC admin_delete_all: audit dan hapus dalam satu transaksi.
-- 12. Produk publik dapat dibaca anon dan pengguna authenticated nonadmin.
-- 13. Batas pesanan diserialkan antartransaksi, termasuk insert langsung.
-- 14. RPC admin_set_site: perubahan satu slot Tampilan digabungkan secara atomik.

-- ===== Admin: hanya akun dengan email ini yang boleh menulis =====
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from auth.users
    where id = auth.uid()
      and email = 'halo@heritiersduvide.id'  -- <-- GANTI dengan email login admin
  );
$$;

-- ===== Tabel =====
create table if not exists products (
  id text primary key,
  g text not null default 'pria',
  c text not null default 'rtw',
  n text not null,
  p integer not null default 0,
  s text not null default 'tee',
  nw boolean not null default false,
  hidden boolean not null default false,
  d text, z text[], x text[], img text,
  created_at timestamptz not null default now()
);
create table if not exists archive (
  id text primary key,
  n text not null,
  p integer not null default 0,
  s text not null default 'tee',
  season text not null,
  img text,
  created_at timestamptz not null default now()
);
create table if not exists site (
  id text primary key,
  data jsonb not null default '{}'
);
create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  no text, items jsonb, total integer, info jsonb, ship integer,
  status text not null default 'baru',
  ts bigint
);
alter table orders add column if not exists request_id uuid;
alter table orders add column if not exists request_hash text;
create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  action text not null,
  target text,
  ts timestamptz not null default now()
);

alter table products enable row level security;
alter table archive  enable row level security;
alter table site     enable row level security;
alter table orders   enable row level security;
alter table audit_log enable row level security;

-- ===== Revisi editor atomik =====
alter table public.products add column if not exists revision uuid not null default pg_catalog.gen_random_uuid();
alter table public.archive add column if not exists revision uuid not null default pg_catalog.gen_random_uuid();

-- Revisi berasal dari server, termasuk ketika client lama mengirim upsert.
create or replace function public.admin_record_revision()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.revision := pg_catalog.gen_random_uuid();
  return new;
end;
$$;
revoke all on function public.admin_record_revision() from public, anon, authenticated;

drop trigger if exists admin_record_revision on public.products;
create trigger admin_record_revision before insert or update on public.products
  for each row execute function public.admin_record_revision();
drop trigger if exists admin_record_revision on public.archive;
create trigger admin_record_revision before insert or update on public.archive
  for each row execute function public.admin_record_revision();
-- ===== Akhir revisi editor atomik =====

-- ===== Baca: pengunjung hanya melihat produk yang tidak disembunyikan =====
drop policy if exists "baca produk"  on products;
drop policy if exists "baca produk anon" on products;
drop policy if exists "baca produk admin" on products;
drop policy if exists "baca arsip"   on archive;
drop policy if exists "baca tampilan" on site;
create policy "baca produk anon"  on products for select to anon, authenticated using (hidden = false);
create policy "baca produk admin" on products for select to authenticated using (public.is_admin());
create policy "baca arsip"    on archive  for select using (true);
create policy "baca tampilan" on site     for select using (true);

-- ===== Tulis: hanya akun admin (lihat is_admin di atas) =====
drop policy if exists "admin produk"  on products;
drop policy if exists "admin arsip"   on archive;
drop policy if exists "admin tampilan" on site;
create policy "admin produk"   on products for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin arsip"    on archive  for all to authenticated using (public.is_admin()) with check (public.is_admin());
-- Tulis Tampilan hanya lewat RPC agar client lama tidak menimpa seluruh konfigurasi.

-- Penguncian baris berlaku lintas perangkat, termasuk saat konfigurasi belum ada.
create or replace function public.admin_set_site(p_key text, p_value text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current jsonb;
  v_next jsonb;
begin
  if not public.is_admin() then raise exception 'akses admin diperlukan'; end if;
  if p_key is null or p_key not in ('heroM','heroW','video','videoM') then
    raise exception 'slot tampilan tidak dikenal';
  end if;
  if p_value is not null and p_value !~ '^https://[^[:space:]/?#@]+([/?#][^[:space:]]*)?$' then
    raise exception 'URL tampilan harus HTTPS dan valid';
  end if;
  insert into public.site(id,data) values('config','{}'::jsonb) on conflict(id) do nothing;
  select data into v_current from public.site where id='config' for update;
  if jsonb_typeof(v_current) is distinct from 'object' then
    raise exception 'konfigurasi tampilan tidak valid';
  end if;
  v_next := case when p_value is null then v_current - p_key
    else jsonb_set(v_current,array[p_key],to_jsonb(p_value)) end;
  update public.site set data=v_next where id='config';
  return jsonb_build_object('previous',v_current->p_key,'data',v_next);
end;
$$;
revoke all on function public.admin_set_site(text,text) from public, anon;
grant execute on function public.admin_set_site(text,text) to authenticated;

-- ===== Pesanan: pembeli boleh membuat, hanya admin yang boleh membaca/mengubah =====
-- Total dan status tetap dihitung/dipaksa di server (lihat trigger di bawah).
drop policy if exists "pembeli buat pesanan" on orders;
drop policy if exists "admin pesanan" on orders;
create policy "pembeli buat pesanan" on orders for insert to anon, authenticated with check (true);
create policy "admin pesanan" on orders for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Nomor pesanan harus unik (mencegah duplikat dari client)
create unique index if not exists orders_no_unique on orders (no) where no is not null;
create unique index if not exists orders_request_unique on orders (request_id) where request_id is not null;

-- Status hanya boleh nilai yang dikenal; total/ongkir tidak boleh negatif
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_status_valid') then
    alter table orders add constraint orders_status_valid check (status in ('baru','diproses','dikirim','selesai'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'orders_total_nonneg') then
    alter table orders add constraint orders_total_nonneg check (total is null or total >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'orders_ship_nonneg') then
    alter table orders add constraint orders_ship_nonneg check (ship is null or ship >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_p_nonneg') then
    alter table products add constraint products_p_nonneg check (p >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'products_n_nonkosong') then
    alter table products add constraint products_n_nonkosong check (char_length(trim(n)) > 0);
  end if;
end $$;

-- Trigger: validasi pesanan di server sebelum disimpan.
-- - status selalu dipaksa 'baru', waktu selalu dari server
-- - items harus array JSONB; tiap item punya id/n/z dan q integer > 0
-- - tiap id harus ada di products dan tidak hidden; total dihitung ulang
--   dari harga produk di DB + ongkir (ongkir hanya 25000 atau 60000)
-- - ukuran wajib tersedia di produk dan tidak tercatat habis
-- - rate limit: tolak bila sudah ada 20 pesanan dalam 60 detik terakhir
-- Fungsi ini SECURITY DEFINER supaya hitung total dan rate limit jalan
-- apa pun aturan RLS yang berlaku untuk pembeli.
create or replace function public.orders_insert_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer := 0;
  v_item jsonb;
  v_pid text;
  v_price integer;
  v_hidden boolean;
  v_qty integer;
  v_size text;
  v_sizes text[];
  v_sold text[];
  v_type text;
  v_name text;
  v_field text;
  v_items jsonb := '[]'::jsonb;
begin
  if new.no is null or char_length(trim(new.no)) not between 1 and 100 then
    raise exception 'nomor pesanan wajib diisi';
  end if;
  if jsonb_typeof(new.info) is distinct from 'object' then
    raise exception 'informasi pembeli tidak valid';
  end if;
  foreach v_field in array array['email','ln','address','city','prov','zip','phone','country','pay']
  loop
    if jsonb_typeof(new.info -> v_field) is distinct from 'string'
      or char_length(trim(new.info ->> v_field)) not between 1 and 1000 then
      raise exception 'informasi pembeli tidak lengkap: %', v_field;
    end if;
  end loop;
  if new.info ->> 'email' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or new.info ->> 'country' not in ('Indonesia','Singapura','Malaysia')
    or new.info ->> 'pay' not in ('Transfer bank / virtual account','QRIS','Kartu kredit atau debit') then
    raise exception 'kontak atau pilihan checkout tidak valid';
  end if;
  if (new.info ->> 'country' = 'Singapura' and new.info ->> 'zip' !~ '^[0-9]{6}$')
    or (new.info ->> 'country' <> 'Singapura' and new.info ->> 'zip' !~ '^[0-9]{5}$') then
    raise exception 'kode pos tidak valid';
  end if;
  -- Kunci bersama mencakup RPC dengan UUID berbeda dan insert langsung.
  perform pg_advisory_xact_lock(hashtextextended('public.orders:minute-limit',0));
  new.status := 'baru';
  new.ts := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  if (select count(*) from public.orders where ts > new.ts - 60000) >= 20 then
    raise exception 'terlalu banyak pesanan, coba lagi sebentar';
  end if;
  if new.ship is null or new.ship not in (25000, 60000) then
    raise exception 'ongkir tidak dikenal';
  end if;
  if new.items is null or jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) = 0 then
    raise exception 'items pesanan tidak valid';
  end if;
  for v_item in select * from jsonb_array_elements(new.items)
  loop
    if not (v_item ? 'id' and v_item ? 'n' and v_item ? 'z' and v_item ? 'q') then
      raise exception 'item pesanan tidak lengkap';
    end if;
    v_pid := v_item ->> 'id';
    if jsonb_typeof(v_item -> 'q') is distinct from 'number' or (v_item ->> 'q')::numeric % 1 <> 0 or (v_item ->> 'q')::integer <= 0 then
      raise exception 'jumlah item tidak valid';
    end if;
    v_qty := (v_item ->> 'q')::integer;
    if jsonb_typeof(v_item -> 'z') is distinct from 'string' then
      raise exception 'ukuran item tidak valid';
    end if;
    v_size := v_item ->> 'z';
    select p, hidden, z, x, s, n into v_price, v_hidden, v_sizes, v_sold, v_type, v_name from public.products where id = v_pid for share;
    if not found then
      raise exception 'produk tidak ditemukan: %', v_pid;
    end if;
    if v_hidden then
      raise exception 'produk disembunyikan: %', v_pid;
    end if;
    if coalesce(array_length(v_sizes, 1), 0) = 0 then
      v_sizes := case
        when v_type = 'shoe' then array['39','40','41','42','43','44']
        when v_type in ('tee','hood','pants','coat') then array['XS','S','M','L','XL','2XL']
        else array['Satu ukuran']
      end;
    end if;
    if not coalesce(v_size = any(v_sizes), false) or coalesce(v_size = any(v_sold), false) then
      raise exception 'ukuran tidak tersedia: %', v_size;
    end if;
    v_total := v_total + v_price * v_qty;
    v_items := v_items || jsonb_build_array(jsonb_build_object('id',v_pid,'n',v_name,'p',v_price,'z',v_size,'q',v_qty));
  end loop;
  if new.total is null or new.total <> v_total + new.ship then
    raise exception 'total pesanan tidak cocok';
  end if;
  new.items := v_items;
  return new;
end;
$$;
drop trigger if exists orders_insert_guard on orders;
create trigger orders_insert_guard before insert on orders
for each row execute function public.orders_insert_guard();

-- UUID permintaan disimpan pembeli untuk mengonfirmasi ulang hasil yang sama.
-- RPC hanya mengembalikan nomor pesanan, tanpa membuka data pembeli.
create or replace function public.place_order(p_request_id uuid, p_order jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_hash text;
begin
  if p_request_id is null or jsonb_typeof(p_order) is distinct from 'object' then
    raise exception 'permintaan pesanan tidak valid';
  end if;
  v_hash := encode(sha256(convert_to(p_order::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into v_order from public.orders where request_id = p_request_id;
  if found then
    if v_order.request_hash is distinct from v_hash then
      raise exception 'permintaan pesanan sudah digunakan dengan data berbeda';
    end if;
    return jsonb_build_object('no',v_order.no);
  end if;
  insert into public.orders(no,items,total,info,ship,request_id,request_hash)
    values(p_order->>'no',p_order->'items',(p_order->>'total')::integer,p_order->'info',(p_order->>'ship')::integer,p_request_id,v_hash)
    returning * into v_order;
  return jsonb_build_object('no',v_order.no);
end;
$$;
revoke all on function public.place_order(uuid,jsonb) from public;
grant execute on function public.place_order(uuid,jsonb) to anon, authenticated;

-- ===== Audit: jejak aksi berbahaya dari dashboard =====
drop policy if exists "audit tulis" on audit_log;
drop policy if exists "audit baca" on audit_log;
create policy "audit tulis" on audit_log for insert to authenticated with check (public.is_admin());
create policy "audit baca" on audit_log for select to authenticated using (public.is_admin());

-- Pencatatan dan penghapusan harus berhasil dalam transaksi yang sama.
create or replace function public.admin_delete_all(p_table text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count bigint;
begin
  if not public.is_admin() then raise exception 'akses admin diperlukan'; end if;
  if p_table not in ('products','archive','orders') or p_table is null then
    raise exception 'target penghapusan tidak dikenal';
  end if;
  insert into public.audit_log(action,target) values('hapus_semua',p_table);
  if p_table = 'products' then delete from public.products;
  elsif p_table = 'archive' then delete from public.archive;
  else delete from public.orders;
  end if;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.admin_delete_all(text) from public;
grant execute on function public.admin_delete_all(text) to authenticated;

-- ===== Tempat penyimpanan foto dan video =====
insert into storage.buckets (id, name, public) values ('media', 'media', true)
  on conflict (id) do nothing;
drop policy if exists "media baca"  on storage.objects;
drop policy if exists "media tulis" on storage.objects;
drop policy if exists "media ubah"  on storage.objects;
drop policy if exists "media hapus" on storage.objects;
create policy "media baca"  on storage.objects for select using (bucket_id = 'media');
create policy "media tulis" on storage.objects for insert to authenticated
  with check (bucket_id = 'media'
    and public.is_admin()
    and ((metadata ->> 'mimetype') like 'image/%' or (metadata ->> 'mimetype') like 'video/%')
    and name ~* '\.(jpe?g|png|webp|gif|mp4|webm|mov|m4v)$');
create policy "media ubah"  on storage.objects for update to authenticated using (bucket_id = 'media' and public.is_admin());
create policy "media hapus" on storage.objects for delete to authenticated using (bucket_id = 'media' and public.is_admin());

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
