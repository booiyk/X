-- Migrasi khusus penguncian batas pesanan untuk database yang sudah memakai skema X.
-- Verifikasi dahulu di development/test; data, definisi admin, trigger, dan hak akses dipertahankan.
begin;

do $$
begin
  if to_regclass('public.orders') is null or to_regclass('public.products') is null
    or to_regprocedure('public.orders_insert_guard()') is null then
    raise exception 'skema awal X belum tersedia: public.orders, public.products, dan public.orders_insert_guard() diperlukan';
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgrelid='public.orders'::regclass and tgname='orders_insert_guard'
      and tgfoid='public.orders_insert_guard()'::regprocedure
      and tgtype=7 and tgenabled in ('O','A') and tgqual is null
      and not tgisinternal
  ) then
    raise exception 'trigger orders_insert_guard BEFORE INSERT FOR EACH ROW harus aktif pada public.orders';
  end if;
  if exists (
    select 1 from unnest(array['no','info','items','ship','total','status','ts']) required(name)
    where not exists (
      select 1 from pg_attribute
      where attrelid='public.orders'::regclass and attname=required.name
        and attnum>0 and not attisdropped
    )
  ) or exists (
    select 1 from unnest(array['id','p','hidden','z','x','s','n']) required(name)
    where not exists (
      select 1 from pg_attribute
      where attrelid='public.products'::regclass and attname=required.name
        and attnum>0 and not attisdropped
    )
  ) then
    raise exception 'kolom skema pesanan/produk X belum lengkap; verifikasi skema awal sebelum migrasi';
  end if;
end;
$$;

-- CREATE OR REPLACE mempertahankan pemilik, hak akses, dan trigger yang sudah terpasang.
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

commit;
