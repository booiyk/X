alter table public.products add column if not exists color text,
 add column if not exists capsule text, add column if not exists measurements text,
 add column if not exists preorder_date date;

create table if not exists public.store_team(
 email text primary key check(email=lower(trim(email))),created_at timestamptz default now());
alter table public.store_team enable row level security;
revoke all on public.store_team from public,anon,authenticated;
grant select,insert,delete on public.store_team to authenticated;
drop policy if exists team_owner on public.store_team;
create policy team_owner on public.store_team for all to authenticated using(public.is_admin()) with check(public.is_admin());

create or replace function public.store_support() returns boolean language sql stable security definer set search_path='' as $$
select public.is_admin() or exists(select from public.store_team t join auth.users u on lower(u.email)=t.email where u.id=auth.uid() and u.email_confirmed_at is not null)
$$;
revoke all on function public.store_support() from public,anon;
grant execute on function public.store_support() to authenticated;

create table if not exists public.store_cases(
 id uuid primary key default gen_random_uuid(),order_id uuid not null references public.orders on delete cascade,
 kind text not null check(kind in ('retur','tukar','ulasan')),product text not null default '',
 note text not null check(char_length(trim(note)) between 1 and 600),stars integer check(stars between 1 and 5),
 photo text check(photo is null or (length(photo)<=160000 and photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$')),
 state text not null default 'baru' check(state in ('baru','diproses','disetujui','ditolak','selesai')),
 created_at timestamptz not null default now(),unique(order_id,kind,product));
alter table public.store_cases enable row level security;
revoke all on public.store_cases from public,anon,authenticated;
grant select,update(state) on public.store_cases to authenticated;
drop policy if exists support_cases on public.store_cases;
create policy support_cases on public.store_cases for all to authenticated using(public.store_support()) with check(public.store_support());

create or replace function public.open_case(p_order text,p_kind text,p_note text,p_product text default '',p_stars int default null,p_photo text default null)
returns void language plpgsql security definer set search_path='' as $$
declare oid uuid;
begin
 select o.id into oid from public.orders o join auth.users u on lower(u.email)=lower(o.info->>'email')
 where u.id=auth.uid() and u.email_confirmed_at is not null and o.no=p_order and o.status in ('dikirim','selesai')
 and (p_kind<>'ulasan' or (o.status='selesai' and p_stars is not null and exists(select from jsonb_array_elements(o.items) i where i->>'id'=p_product)));
 if oid is null then raise exception 'Pesanan tidak memenuhi syarat'; end if;
 insert into public.store_cases(order_id,kind,note,product,stars,photo)
 values(oid,p_kind,p_note,case when p_kind='ulasan' then p_product else '' end,p_stars,case when p_kind='ulasan' then p_photo end);
end $$;
revoke all on function public.open_case(text,text,text,text,int,text) from public,anon;
grant execute on function public.open_case(text,text,text,text,int,text) to authenticated;

create or replace function public.product_reviews(p_product text) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(r)),'[]') from (select stars,note,photo from public.store_cases
 where product=p_product and kind='ulasan' and state='disetujui' order by created_at desc limit 12) r
$$;
grant execute on function public.product_reviews(text) to anon,authenticated;

create or replace function public.my_purchases() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('no',o.no,'status',o.status,'total',o.total,'ts',o.ts,'ship',o.ship,
 'items',o.items,'cases',(select jsonb_agg(jsonb_build_object('kind',c.kind,'state',c.state)) from public.store_cases c where c.order_id=o.id),
 'courier',s.courier,'tracking',s.tracking) order by o.ts desc),'[]'::jsonb)
 from public.orders o left join public.shipments s on s.id=o.id
 join auth.users u on u.id=auth.uid() and u.email_confirmed_at is not null and lower(u.email)=lower(o.info->>'email')
$$;
revoke all on function public.my_purchases() from public,anon;
grant execute on function public.my_purchases() to authenticated;

-- Only stock changes and paid receipts affect business reporting. Analytics are anonymous estimates.
create table if not exists public.store_funnel(
 cart_id uuid primary key,updated_at timestamptz not null default now(),stage text not null check(stage in ('cart','checkout','ordered','cleared')));
alter table public.store_funnel enable row level security;
revoke all on public.store_funnel from public,anon,authenticated;
grant select on public.store_funnel to authenticated;
drop policy if exists funnel_owner on public.store_funnel;
create policy funnel_owner on public.store_funnel for select to authenticated using(public.is_admin());
create or replace function public.cart_event(p_cart uuid,p_stage text) returns void language plpgsql security definer set search_path='' as $$
begin
 if (select count(*) from public.store_funnel where updated_at>now()-interval '1 minute')>=120 then return; end if;
 insert into public.store_funnel(cart_id,stage) values(p_cart,p_stage)
 on conflict(cart_id) do update set stage=excluded.stage,updated_at=now() where public.store_funnel.stage<>'ordered';
end $$;
grant execute on function public.cart_event(uuid,text) to anon,authenticated;
create index if not exists store_funnel_age on public.store_funnel(updated_at);
create schema if not exists hdv_internal;
revoke all on schema hdv_internal from public,anon,authenticated;
create table if not exists hdv_internal.snapshots(day date primary key, payload jsonb not null);
revoke all on hdv_internal.snapshots from public,anon,authenticated;
create or replace function hdv_internal.capture_store() returns void language plpgsql security definer set search_path='' as $$
begin
 insert into hdv_internal.snapshots values((now() at time zone 'Asia/Jakarta')::date,jsonb_build_object(
 'products',(select jsonb_agg(p) from public.products p),'orders',(select jsonb_agg(o) from public.orders o),
 'rates',(select jsonb_agg(r) from public.shipping_rates r),'shipments',(select jsonb_agg(s) from public.shipments s),
 'costs',(select jsonb_agg(c) from public.store_costs c),'site',(select jsonb_agg(s) from public.site s),
 'archive',(select jsonb_agg(s) from public.archive s),'vouchers',(select jsonb_agg(v) from public.vouchers v),
 'holds',(select jsonb_agg(h) from public.order_holds h))) on conflict(day) do nothing;
 delete from hdv_internal.snapshots where day<(now() at time zone 'Asia/Jakarta')::date-6;
 delete from public.store_funnel where updated_at<now()-interval '30 days';
end $$;
revoke all on function hdv_internal.capture_store() from public,anon,authenticated;
notify pgrst,'reload schema';

-- Preserve the delivery estimate shown when the order was created.
create or replace function public.record_preorders() returns trigger language plpgsql security definer set search_path='' as $$
begin
  select jsonb_agg(case when p.preorder_date is not null then i||jsonb_build_object('preorder',p.preorder_date) else i end order by k)
    into new.items from jsonb_array_elements(new.items) with ordinality a(i,k)
    left join public.products p on p.id=i->>'id';
  return new;
end $$;
revoke all on function public.record_preorders() from public,anon,authenticated;
drop trigger if exists record_preorders on public.orders;
create trigger record_preorders before insert on public.orders for each row execute function public.record_preorders();
