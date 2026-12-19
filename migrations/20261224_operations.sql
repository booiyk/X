create table public.shop_profile(
 id boolean primary key default true check(id),
 name text not null check(length(trim(name)) between 1 and 90),
 email text check(email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'),
 phone text check(phone ~ '^[0-9]{8,15}$'),
 days integer not null default 7 check(days between 1 and 365));
insert into public.shop_profile(name) values('Héritiers du Vide');
create table public.shop_events(
 seq bigint generated always as identity primary key, at_time timestamptz default clock_timestamp(),
 actor uuid default auth.uid(), entity text not null, item text, action text not null,
 before_stock jsonb, after_stock jsonb, phase text, deadline timestamptz);
create index shop_event_item on public.shop_events(entity,item,seq desc);
create table public.customer_notes(
 email text primary key check(length(email) between 3 and 254),
 note text not null check(length(note)<=500));
alter table public.shop_profile enable row level security;
alter table public.shop_events enable row level security;
alter table public.customer_notes enable row level security;
revoke all on public.shop_profile,public.shop_events,public.customer_notes from public,anon,authenticated;
grant select on public.shop_profile to anon,authenticated;
grant update on public.shop_profile to authenticated;
grant select on public.shop_events to authenticated;
grant select,insert,update,delete on public.customer_notes to authenticated;
create policy public_profile on public.shop_profile for select using(true);
create policy update_profile on public.shop_profile for update to authenticated using(public.is_admin()) with check(public.is_admin());
create policy read_events on public.shop_events for select to authenticated using(public.is_admin());
create policy manage_notes on public.customer_notes for all to authenticated using(public.is_admin()) with check(public.is_admin());

create function hdv_internal.log_store() returns trigger language plpgsql security definer set search_path='' as $$
declare a jsonb:=to_jsonb(old); b jsonb:=to_jsonb(new); rowdata jsonb:=coalesce(b,a);
begin
 insert into public.shop_events(entity,item,action,before_stock,after_stock,phase,deadline)
 values(tg_table_name,coalesce(rowdata->>'id',rowdata->>'order_id',rowdata->>'code'),tg_op,a->'stock',b->'stock',
 case when tg_table_name='orders' and a->>'status' is distinct from b->>'status' then b->>'status' end,
 case when tg_table_name='orders' and b->>'status'='selesai' and a->>'status' is distinct from 'selesai'
 then clock_timestamp()+make_interval(days=>(select days from public.shop_profile)) end);
 return null;
end $$;
revoke all on function hdv_internal.log_store() from public,anon,authenticated;
do $$ declare t text; begin
 foreach t in array array['orders','products','archive','site','store_costs','shipments','vouchers','shipping_rates','store_cases','rewards','reward_claims','refund_records','campaigns','shop_profile','customer_notes','store_team'] loop
 execute format('create trigger shop_history after insert or update or delete on public.%I for each row execute function hdv_internal.log_store()',t);
 end loop;
end $$;
create function hdv_internal.check_return() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.kind in ('retur','tukar') and exists(select from public.shop_events
 where entity='orders' and item=new.order_id::text and phase='selesai' and deadline<clock_timestamp()) then
 raise exception 'Batas pengajuan berakhir'; end if;
 return new;
end $$;
revoke all on function hdv_internal.check_return() from public,anon,authenticated;
create trigger return_window before insert on public.store_cases for each row execute function hdv_internal.check_return();

create function public.purchase_steps() returns table(order_no text,phase text,at_time timestamptz,deadline timestamptz)
language sql stable security definer set search_path='' as $$
 select o.no,e.phase,e.at_time,e.deadline from public.orders o
 join auth.users u on u.id=auth.uid() and u.email_confirmed_at is not null and lower(u.email)=lower(o.info->>'email')
 join public.shop_events e on e.entity='orders' and e.item=o.id::text where e.phase is not null order by e.seq desc
$$;
create function public.catalog_batch(rows_in jsonb) returns integer language plpgsql security definer set search_path='' as $$
declare input_row jsonb; num int:=0;
begin
 if not public.is_admin() or jsonb_array_length(rows_in) not between 1 and 250 then raise exception 'Batch tidak diizinkan';end if;
 for input_row in select value from jsonb_array_elements(rows_in) order by value->>'id' loop
 if coalesce(length(trim(input_row->>'n')),0) not between 1 and 180 or coalesce((input_row->>'p')::int,0)<1
 or length(input_row->>'d')>5000 or length(input_row->>'color')>80 or length(input_row->>'capsule')>100 then raise exception 'Periksa nama, harga dan keterangan';end if;
 if coalesce(input_row->>'id','')='' then
 insert into public.products(id,n,p,g,c,s,hidden,d,color,capsule,stock)
 values(gen_random_uuid()::text,trim(input_row->>'n'),(input_row->>'p')::int,'pria','rtw','tee',true,input_row->>'d',input_row->>'color',input_row->>'capsule','{}');
 else
 update public.products set n=trim(input_row->>'n'),p=(input_row->>'p')::int,d=input_row->>'d',color=input_row->>'color',capsule=input_row->>'capsule'
 where id=input_row->>'id' and revision=(input_row->>'revision')::uuid;
 if not found then raise exception 'Produk berubah, ekspor ulang sebelum menyimpan'; end if;
 end if;
 num:=num+1;
 end loop;
 return num;
end $$;
revoke all on function public.purchase_steps(),public.catalog_batch(jsonb) from public,anon;
grant execute on function public.purchase_steps(),public.catalog_batch(jsonb) to authenticated;
notify pgrst,'reload schema';

create function hdv_internal.capture_operations() returns trigger language plpgsql set search_path='' as $$
begin
 new.payload:=new.payload||jsonb_build_object(
 'shop_profile',(select jsonb_agg(t.*) from public.shop_profile t),
 'customer_notes',(select jsonb_agg(t.*) from public.customer_notes t),
 'shop_events',(select jsonb_agg(t.*) from public.shop_events t where phase is not null or at_time>now()-interval '30 days'));
 return new;
end $$;
revoke all on function hdv_internal.capture_operations() from public,anon,authenticated;
create trigger capture_operations before insert on hdv_internal.snapshots for each row execute function hdv_internal.capture_operations();
