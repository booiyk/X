alter table public.shop_profile add column maintenance boolean not null default false,
 add column eta_min integer,add column eta_max integer,
 add check((eta_min is null and eta_max is null) or (eta_min is not null and eta_max is not null and eta_min between 1 and 365 and eta_max between eta_min and 365));
alter table public.products add column low_limit int not null default 3 check(low_limit between 0 and 100000),
 add column coming boolean not null default false;
alter table public.vouchers add column starts timestamptz,add column ends timestamptz,
 add column quota int check(quota>0),add column flash boolean not null default false,
 add column claimed int not null default 0 check(claimed>=0),
 add check(ends>starts),add check(not flash or (ends is not null and starts is not null));
update public.vouchers v set claimed=(select count(*) from public.orders o where upper(trim(o.info->>'voucher'))=v.code and o.status not in ('dibatalkan','kedaluwarsa'));

create or replace function public.discount_for(p_code text) returns integer
language sql stable security definer set search_path='' as $$
 select coalesce((select amount from public.vouchers where code=upper(trim(p_code)) and active
 and (starts is null or starts<=now()) and (ends is null or ends>now()) and (quota is null or claimed<quota)),0)
$$;
create function public.live_deals() returns table(code text,amount int,ends timestamptz)
language sql stable security definer set search_path='' as $$
 select v.code,v.amount,v.ends from public.vouchers v where v.flash and public.discount_for(v.code)>0 order by v.ends limit 5
$$;
grant execute on function public.live_deals() to authenticated,anon;

create function hdv_internal.check_store() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (select maintenance from public.shop_profile) then raise exception 'Pemesanan sedang dijeda'; end if;
 if exists(select from jsonb_array_elements(new.items) i join public.products p on p.id=i->>'id' where p.coming) then raise exception 'Produk belum diluncurkan';end if;
 return new;
end $$;
create trigger store_availability before insert on public.orders for each row execute function hdv_internal.check_store();
create function hdv_internal.voucher_usage() returns trigger language plpgsql security definer set search_path='' as $$
declare token text:=upper(trim(new.info->>'voucher'));
begin
 if nullif(token,'') is null then return null;end if;
 if tg_op='INSERT' then
  update public.vouchers set claimed=claimed+1 where code=token and active and amount=(new.info->>'discount')::int
   and (starts is null or starts<=clock_timestamp()) and (ends is null or ends>clock_timestamp()) and (quota is null or claimed<quota);
  if not found then raise exception 'Kuota atau masa voucher berakhir';end if;
 elsif new.status in ('dibatalkan','kedaluwarsa') and old.status is distinct from new.status then
  update public.vouchers set claimed=greatest(0,claimed-1) where code=token;
 end if;
 return null;
end $$;
create trigger voucher_usage after insert or update of status on public.orders for each row execute function hdv_internal.voucher_usage();

create table public.payment_proofs(
 order_id uuid primary key references public.orders on delete cascade, image text not null
 check(length(image) between 30 and 750000 and image ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+=*$'),
 submitted timestamptz not null default clock_timestamp(), state text not null default 'ditinjau' check(state in ('ditinjau','ditolak','diterima')),
 reviewed_by uuid, reviewed_at timestamptz);
create table public.stock_watch(
 member uuid default auth.uid() references auth.users on delete cascade,product text references public.products on delete cascade,
 size text check(length(size) between 1 and 60),primary key(member,product,size));
create table public.store_views(day date not null, visitor uuid not null, page text not null,primary key(day,visitor,page));
alter table public.payment_proofs enable row level security;
alter table public.stock_watch enable row level security;
alter table public.store_views enable row level security;
revoke all on public.payment_proofs,public.stock_watch,public.store_views from public,anon,authenticated;
grant select on public.payment_proofs to authenticated;
grant select,insert,delete on public.stock_watch to authenticated;
create policy verify_payments on public.payment_proofs for select to authenticated using(public.is_admin());
create policy watch_own on public.stock_watch for all to authenticated using(member=auth.uid()) with check(member=auth.uid());

create function public.my_pending() returns table(order_no text,deadline timestamptz,proof text)
language sql stable security definer set search_path='' as $$
 select o.no,o.hold_until,r.state from public.orders o join auth.users u on u.id=auth.uid() and u.email_confirmed_at is not null
 and lower(u.email)=lower(o.info->>'email') left join public.payment_proofs r on r.order_id=o.id
 where o.status='menunggu' and o.info->>'pay'<>'Midtrans' and o.payment_url is null
$$;
create function public.manual_order(p_no text,p_action text,p_image text default null)
returns void language plpgsql security definer set search_path='' as $$
declare target public.orders; current_state text;
begin
 select o.* into strict target from public.orders o join auth.users u on u.id=auth.uid() and u.email_confirmed_at is not null
 and lower(u.email)=lower(o.info->>'email') where o.no=p_no and o.status='menunggu' and o.hold_until>clock_timestamp()
 and o.info->>'pay'<>'Midtrans' and o.payment_url is null for update of o;
 select state into current_state from public.payment_proofs where order_id=target.id;
 if current_state='ditinjau' then raise exception 'Bukti sedang ditinjau';end if;
 if p_action='cancel' then
  update public.orders set status='dibatalkan' where id=target.id;
 elsif p_action='upload' then
  insert into public.payment_proofs(order_id,image) values(target.id,p_image)
  on conflict(order_id) do update set image=excluded.image,submitted=clock_timestamp(),state='ditinjau',reviewed_by=null,reviewed_at=null;
 else raise exception 'Tindakan tidak tersedia';end if;
end $$;
create function public.review_transfer(oid uuid,stamp timestamptz,approve boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 if not public.is_admin() or approve is null then raise exception 'Khusus admin';end if;
 perform 1 from public.orders where id=oid and status='menunggu' and info->>'pay'<>'Midtrans' and payment_url is null and hold_until>clock_timestamp() for update;
 if not found then raise exception 'Periksa status atau reservasi';end if;
 update public.payment_proofs set state=case when approve then 'diterima' else 'ditolak' end,reviewed_by=auth.uid(),reviewed_at=clock_timestamp()
 where order_id=oid and submitted=stamp and state='ditinjau';
 if not found then raise exception 'Bukti berubah';end if;
 if approve then update public.orders set status='lunas' where id=oid;end if;
end $$;
create function hdv_internal.guard_transfer() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.status='menunggu' and new.status in ('lunas','dibatalkan') and exists(select from public.payment_proofs where order_id=old.id and state='ditinjau') then
 raise exception 'Tinjau bukti di Pembayaran terlebih dahulu';end if;
 return new;
end $$;
create trigger check_transfer before update of status on public.orders for each row execute function hdv_internal.guard_transfer();
create function public.record_view(device uuid,slug text) returns void language plpgsql security definer set search_path='' as $$
begin
 if slug='/' or exists(select from public.products where id=slug and not hidden) then
  insert into public.store_views values((now() at time zone 'Asia/Jakarta')::date,device,slug) on conflict do nothing;
 end if;
end $$;
create function public.view_counts() returns table(slug text,devices bigint) language sql stable security definer set search_path='' as $$
 select page,count(distinct visitor) from public.store_views where public.is_admin() and day>(now() at time zone 'Asia/Jakarta')::date-30 group by page order by 2 desc
$$;
revoke all on function public.view_counts(),public.manual_order(text,text,text),public.review_transfer(uuid,timestamptz,boolean),public.my_pending() from public,anon;
grant execute on function public.view_counts(),public.manual_order(text,text,text),public.review_transfer(uuid,timestamptz,boolean),public.my_pending() to authenticated;
grant execute on function public.record_view(uuid,text) to authenticated,anon;
revoke all on function hdv_internal.check_store(),hdv_internal.voucher_usage(),hdv_internal.guard_transfer() from public,anon,authenticated;
create function hdv_internal.daily_housekeeping() returns trigger language plpgsql security definer set search_path='' as $$
begin
 delete from public.store_views where day<=(now() at time zone 'Asia/Jakarta')::date-30;
 delete from public.payment_proofs r using public.orders o where o.id=r.order_id and r.submitted<now()-interval '30 days' and o.status<>'menunggu';
 new.payload:=new.payload||jsonb_build_object('stock_watch',(select jsonb_agg(w.*) from public.stock_watch w));
 return new;
end $$;
revoke all on function hdv_internal.daily_housekeeping() from public,anon,authenticated;
create trigger daily_housekeeping before insert on hdv_internal.snapshots for each row execute function hdv_internal.daily_housekeeping();
notify pgrst,'reload schema';
