begin;
create table if not exists public.store_costs(
 id text primary key references public.products on delete cascade,
 cost integer check(cost>=0), grams integer check(grams>0));
create table if not exists public.shipments(
 id uuid primary key references public.orders on delete cascade,
 courier text not null check(length(courier) between 1 and 50),
 tracking text not null check(length(tracking) between 1 and 100));
create table if not exists public.vouchers(
 code text primary key check(code ~ '^[A-Z0-9_-]{3,24}$'),
 amount integer not null check(amount>0), active boolean not null default true);
create table if not exists public.delivery_quotes(
 id uuid primary key default gen_random_uuid(),zip text not null,items jsonb not null,
 service text not null, price integer not null check(price>0), expires timestamptz default now()+interval '15 min');
alter table public.delivery_quotes enable row level security;
revoke all on public.delivery_quotes from public,anon,authenticated;
do $$ declare t text; begin
 foreach t in array array['store_costs','shipments','vouchers'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon',t);
 execute format('grant select,insert,update,delete on public.%I to authenticated',t);
 execute format('drop policy if exists store_admin on public.%I',t);
 execute format('create policy store_admin on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',t);
 end loop;
 if exists(select from pg_roles where rolname='service_role') then
 grant select,insert on public.delivery_quotes to service_role;
 grant select on public.store_costs to service_role;
 end if;
end $$;
alter table public.orders add column if not exists cost_total bigint;
alter table public.orders add column if not exists hold_until timestamptz;
create or replace function public.discount_for(p_code text) returns integer
language sql stable security definer set search_path='' as $$
 select coalesce((select amount from public.vouchers where code=upper(trim(p_code)) and active),0)
$$;
create or replace function public.track_purchase(p_no text,p_email text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('no',o.no,'status',o.status,'courier',s.courier,'tracking',s.tracking,'deadline',o.hold_until)
 from public.orders o left join public.shipments s on s.id=o.id where o.no=upper(trim(p_no))
 and o.no ~ '^X-[A-F0-9-]{36}$' and lower(o.info->>'email')=lower(trim(p_email))
$$;
create or replace function public.my_purchases() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('no',o.no,'status',o.status,'total',o.total,'ts',o.ts,
 'courier',s.courier,'tracking',s.tracking) order by o.ts desc),'[]'::jsonb)
 from public.orders o left join public.shipments s on s.id=o.id
 join auth.users u on u.id=auth.uid() and u.email_confirmed_at is not null and lower(u.email)=lower(o.info->>'email')
$$;
revoke all on function public.my_purchases() from public,anon;
grant execute on function public.my_purchases() to authenticated;
grant execute on function public.track_purchase(text,text),public.discount_for(text) to anon,authenticated;
create or replace function public.expire_store_orders() returns void language plpgsql
security definer set search_path='' as $$
begin
 update public.orders set status='kedaluwarsa' where status='menunggu' and reserved
 and payment_url is null and hold_until<=clock_timestamp();
 delete from public.delivery_quotes where expires<now();
end $$;
revoke all on function public.expire_store_orders() from public,anon,authenticated;
create or replace function public.orders_insert_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  discount integer:=0;
  shipping_service text;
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
  if nullif(new.info->>'quote','') is null and (not found or new.ship is null or (new.ship is distinct from rate.regular and new.ship is distinct from rate.express)) then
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
  new.hold_until:=clock_timestamp()+interval '12 hours';
  if nullif(new.info->>'quote','') is not null then
    select q.service into shipping_service from public.delivery_quotes q
    where q.id=(new.info->>'quote')::uuid and q.expires>now() and q.price=new.ship
      and new.info->>'country'='Indonesia' and q.zip=new.info->>'zip'
      and q.items=(select jsonb_agg(jsonb_build_object('id',i->>'id','q',i->'q','p',i->'p')) from jsonb_array_elements(v_items) i);
    if not found then raise exception 'Perbarui tarif kurir'; end if;
  else
    shipping_service:=case when new.ship=rate.regular then 'Reguler' else 'Ekspres' end;
  end if;
  if nullif(trim(new.info->>'voucher'),'') is not null then
    discount:=public.discount_for(new.info->>'voucher');
    if discount<=0 or discount>v_total then raise exception 'Voucher tidak berlaku'; end if;
  end if;
  if new.total is null or new.total<>v_total+new.ship-discount then raise exception 'total pesanan tidak cocok'; end if;
  select case when count(c.cost)=count(*) then sum(c.cost::bigint*(i->>'q')::int) end
    into new.cost_total from jsonb_array_elements(v_items) i left join public.store_costs c on c.id=i->>'id';
  new.info:=new.info||jsonb_build_object('service',shipping_service,'discount',discount);
  new.items:=v_items;
  return new;
end;
$$;
notify pgrst,'reload schema';
commit;
