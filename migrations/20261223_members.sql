create table public.wish_items(
 member uuid default auth.uid() references auth.users on delete cascade,
 product text references public.products on delete cascade, primary key(member,product));
create table public.campaigns(
 id boolean primary key default true check(id), label text not null check(length(trim(label)) between 1 and 110),
 starts timestamptz not null, ends timestamptz not null check(ends>starts));
create table public.rewards(
 id uuid primary key default gen_random_uuid(), label text not null check(length(trim(label)) between 1 and 80),
 points int not null check(points>0), active boolean not null default true);
create table public.reward_claims(
 id uuid primary key default gen_random_uuid(),member uuid not null references auth.users on delete cascade,
 label text not null,points int not null check(points>0),created_at timestamptz default now(),
 state text not null default 'diajukan' check(state in ('diajukan','diberikan','ditolak')));
create unique index one_pending on public.reward_claims(member) where state='diajukan';
create table public.refund_records(
 order_id uuid primary key references public.orders on delete cascade, recorded_at timestamptz default now(),
 reference text not null check(length(trim(reference)) between 3 and 90),actor uuid default auth.uid(),amount bigint not null);
do $$ declare t text; begin
 foreach t in array array['campaigns','rewards','reward_claims','wish_items','refund_records'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 end loop;
end $$;
grant select on public.campaigns to anon;
grant insert,update,delete on public.campaigns,public.rewards to authenticated;
grant insert,delete on public.wish_items to authenticated;
grant update(state) on public.reward_claims to authenticated;
create policy mine on public.wish_items for all to authenticated using(member=auth.uid()) with check(member=auth.uid());
create policy current_banner on public.campaigns for select to anon,authenticated using(now()>=starts and now()<ends);
create policy owner_campaign on public.campaigns for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy offers on public.rewards for select to authenticated using(active);
create policy owner_rewards on public.rewards for all to authenticated using(public.is_admin()) with check(public.is_admin());
create policy receipts on public.reward_claims for select to authenticated using(member=auth.uid() or public.is_admin());
create policy resolve on public.reward_claims for update to authenticated using(public.is_admin() and state='diajukan') with check(public.is_admin() and state in ('diberikan','ditolak'));
create policy owner_refunds on public.refund_records for select to authenticated using(public.is_admin());

create function public.claim_reward(offer uuid) returns void language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); earned bigint; used bigint; reward public.rewards;
begin
 perform pg_advisory_xact_lock(hashtextextended(u::text,5));
 select * into strict reward from public.rewards where id=offer and active for share;
 select coalesce(sum(floor((o.total-o.ship)/10000.0)),0) into earned from public.orders o
 join auth.users a on a.id=u and a.email_confirmed_at is not null and lower(a.email)=lower(o.info->>'email')
 where o.status='selesai';
 select coalesce(sum(points),0) into used from public.reward_claims where member=u and state<>'ditolak';
 if earned-used<reward.points then raise exception 'Poin kurang';end if;
 insert into public.reward_claims(member,label,points) values(u,reward.label,reward.points);
end $$;
create function public.note_refund(oid uuid,ref text) returns void language plpgsql security definer set search_path='' as $$
declare paid bigint;
begin
 if not public.is_admin() then raise exception 'Khusus admin';end if;
 update public.orders set status='refund' where id=oid and status in ('retur','selesai','dikirim','diproses','lunas')
 and coalesce(info->>'pay','')<>'Midtrans' returning total into strict paid;
 insert into public.refund_records(order_id,reference,amount) values(oid,trim(ref),paid);
 update public.store_cases set state='selesai' where order_id=oid and kind='retur' and state<>'ditolak';
end $$;
revoke all on function public.note_refund(uuid,text),public.claim_reward(uuid) from public,anon;
grant execute on function public.note_refund(uuid,text),public.claim_reward(uuid) to authenticated;
notify pgrst,'reload schema';
create function public.pending_rewards() returns table(id uuid,email text,label text,points int) language sql stable security definer set search_path='' as $$
 select r.id,a.email::text,r.label,r.points from public.reward_claims r join auth.users a on a.id=r.member
 where public.is_admin() and r.state='diajukan' order by r.created_at
$$;
revoke all on function public.pending_rewards() from public,anon;
grant execute on function public.pending_rewards() to authenticated;

create or replace function hdv_internal.capture_store() returns void language plpgsql security definer set search_path='' as $$
begin
 insert into hdv_internal.snapshots values((now() at time zone 'Asia/Jakarta')::date,jsonb_build_object(
 'products',(select jsonb_agg(p.*) from public.products p),'orders',(select jsonb_agg(o.*) from public.orders o),
 'rates',(select jsonb_agg(r.*) from public.shipping_rates r),'shipments',(select jsonb_agg(s.*) from public.shipments s),
 'costs',(select jsonb_agg(c.*) from public.store_costs c),'site',(select jsonb_agg(s.*) from public.site s),
 'archive',(select jsonb_agg(s.*) from public.archive s),'vouchers',(select jsonb_agg(v.*) from public.vouchers v),
 'holds',(select jsonb_agg(h.*) from public.order_holds h),
 'campaigns',(select jsonb_agg(t.*) from public.campaigns t),
 'rewards',(select jsonb_agg(t.*) from public.rewards t),
 'reward_claims',(select jsonb_agg(t.*) from public.reward_claims t),
 'refund_records',(select jsonb_agg(t.*) from public.refund_records t),
 'wish_items',(select jsonb_agg(t.*) from public.wish_items t),
 'store_cases',(select jsonb_agg(t.*) from public.store_cases t))) on conflict(day) do update
 set payload=excluded.payload||jsonb_build_object('previous_capture',snapshots.payload)
 where jsonb_typeof(snapshots.payload->'products'->0)='number';
 delete from hdv_internal.snapshots where day<(now() at time zone 'Asia/Jakarta')::date-6;
 delete from public.store_funnel where updated_at<now()-interval '30 days';
end $$;
revoke all on function hdv_internal.capture_store() from public,anon,authenticated;
select hdv_internal.capture_store();
