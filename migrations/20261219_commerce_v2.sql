-- Run after the 20261207 migrations. Count inventory before opening checkout.
begin;
alter table public.products add column if not exists stock jsonb not null default '{}';
create or replace function public.validate_stock() returns trigger
language plpgsql set search_path='' as $$
begin
  if jsonb_typeof(new.stock)<>'object' or exists(
    select from jsonb_each(new.stock) where length(trim(key))=0
    or jsonb_typeof(value)<>'number' or value::text !~ '^[0-9]{1,9}$'
  ) then raise exception 'Stok harus berupa jumlah bulat per ukuran'; end if;
  return new;
end $$;
drop trigger if exists validate_stock on public.products;
create trigger validate_stock before insert or update of stock on public.products
for each row execute function public.validate_stock();

create table if not exists public.shipping_rates(
  country text not null check(country in ('Indonesia','Malaysia','Singapura')),
  province text not null default '*',
  regular integer check(regular>0), express integer check(express>0),
  primary key(country,province), check(regular is distinct from express or regular is null)
);
alter table public.shipping_rates enable row level security;
grant select on public.shipping_rates to anon,authenticated;
drop policy if exists rate_read on public.shipping_rates;
create policy rate_read on public.shipping_rates for select to anon,authenticated using(true);
insert into public.shipping_rates values ('Indonesia','*',25000,60000) on conflict do nothing;

alter table public.orders add column if not exists payment_url text;
alter table public.orders add column if not exists reserved boolean not null default false;
alter table public.orders drop constraint if exists orders_status_valid;
alter table public.orders add constraint orders_status_valid check
  (status in ('baru','menunggu','lunas','diproses','dikirim','selesai','dibatalkan','kedaluwarsa','retur','refund'));

-- Keep a foreign key until fulfillment or release. Product IDs cannot be recycled underneath a reservation.
create table if not exists public.order_holds(
  order_id uuid references public.orders(id), product_id text references public.products(id),
  primary key(order_id,product_id)
);
alter table public.order_holds enable row level security;
revoke all on public.order_holds from public,anon,authenticated;

create or replace function public.orders_insert_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  rate public.shipping_rates%rowtype;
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
    or new.info ->> 'pay' not in ('Transfer bank / virtual account','QRIS','Kartu kredit atau debit','Midtrans') then
    raise exception 'kontak atau pilihan checkout tidak valid';
  end if;
  if (new.info ->> 'country' = 'Singapura' and new.info ->> 'zip' !~ '^[0-9]{6}$')
    or (new.info ->> 'country' <> 'Singapura' and new.info ->> 'zip' !~ '^[0-9]{5}$') then
    raise exception 'kode pos tidak valid';
  end if;
  -- Kunci bersama mencakup RPC dengan UUID berbeda dan insert langsung.
  perform pg_advisory_xact_lock(hashtextextended('public.orders:minute-limit',0));
  new.status := 'menunggu';
  new.payment_url := null;
  new.reserved := true;
  if new.info->>'pay'='Midtrans' and (new.request_id is null or
     new.no is distinct from 'X-'||upper(new.request_id::text)) then
    raise exception 'Nomor pembayaran tidak valid';
  end if;
  new.ts := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  if (select count(*) from public.orders where ts > new.ts - 60000) >= 20 then
    raise exception 'terlalu banyak pesanan, coba lagi sebentar';
  end if;
  select * into rate from public.shipping_rates
    where country=new.info->>'country' and province in ('*',trim(new.info->>'prov'))
    order by (province='*') limit 1;
  if not found or new.ship is null or (new.ship is distinct from rate.regular and new.ship is distinct from rate.express) then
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
  new.info := new.info || jsonb_build_object('service',case when new.ship=rate.regular then 'Reguler' else 'Ekspres' end);
  new.items := v_items;
  return new;
end;
$$;

-- Invoker context distinguishes the backend from dashboard writes.
create or replace function public.order_transition() returns trigger
language plpgsql set search_path='' as $$
declare
  online boolean := coalesce(old.info->>'pay'='Midtrans',false);
  backend boolean := current_user in ('service_role','postgres');
begin
  if tg_op='DELETE' then
    if old.reserved then raise exception 'Selesaikan atau batalkan pesanan aktif terlebih dahulu'; end if;
    return old;
  end if;
  if (to_jsonb(new)-'status'-'payment_url') is distinct from (to_jsonb(old)-'status'-'payment_url')
    or (new.payment_url is distinct from old.payment_url and
      (not online or not backend or old.status<>'menunggu' or (old.payment_url is not null and old.payment_url<>'creating'))) then
    raise exception 'Rincian pesanan tidak dapat diganti';
  end if;
  if new.status=old.status then return new; end if;
  if online and not backend and (new.status='refund' or
    (old.status='menunggu' and (old.payment_url is not null or new.status not in ('kedaluwarsa','dibatalkan')))) then
    raise exception 'Konfirmasi melalui Midtrans';
  end if;
  if not (
    (online and backend and old.status='menunggu' and new.status='refund') or
    (old.status='baru' and new.status in ('lunas','diproses','dibatalkan','kedaluwarsa')) or
    (old.status='menunggu' and new.status in ('lunas','dibatalkan','kedaluwarsa')) or
    (old.status in ('lunas','diproses','dikirim','selesai','retur') and new.status='refund') or
    (old.status='lunas' and new.status='diproses') or
    (old.status='diproses' and new.status='dikirim') or
    (old.status='dikirim' and new.status in ('selesai','retur')) or
    (old.status='selesai' and new.status='retur')
  ) then raise exception 'Perubahan status tidak valid'; end if;
  if new.status in ('dibatalkan','kedaluwarsa','refund','dikirim') then new.reserved:=false; end if;
  return new;
end $$;
drop trigger if exists order_transition on public.orders;
create trigger order_transition before update or delete on public.orders
for each row execute function public.order_transition();

-- AFTER INSERT also avoids taking stock on a skipped ON CONFLICT insert.
create or replace function public.apply_stock() returns trigger
language plpgsql security definer set search_path='' as $$
declare line record; delta integer;
begin
  if tg_op='UPDATE' then
    if not old.reserved or new.reserved then return new; end if;
    delete from public.order_holds where order_id=new.id;
    if new.status='dikirim' then return new; end if;
    delta:=1;
  else
    delta:=-1;
    insert into public.order_holds select distinct new.id,item->>'id' from jsonb_array_elements(new.items) item;
  end if;
  for line in select item->>'id' pid,item->>'z' sz,sum((item->>'q')::int) qty
    from jsonb_array_elements(new.items) item group by 1,2 order by 1,2
  loop
    update public.products set stock=jsonb_set(stock,array[line.sz],
      to_jsonb(coalesce((stock->>line.sz)::int,0)+delta*line.qty))
      where id=line.pid and (delta>0 or (stock->>line.sz)::int>=line.qty);
    if not found then raise exception 'Stok tidak cukup untuk ukuran %',line.sz; end if;
  end loop;
  return new;
end $$;
drop trigger if exists apply_stock on public.orders;
create trigger apply_stock after insert or update on public.orders for each row execute function public.apply_stock();
notify pgrst,'reload schema';
commit;
