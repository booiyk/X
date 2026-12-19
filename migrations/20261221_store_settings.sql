create extension if not exists pg_net;
grant insert,update,delete on public.shipping_rates to authenticated;
drop policy if exists rates_admin on public.shipping_rates;
create policy rates_admin on public.shipping_rates for all to authenticated using(public.is_admin()) with check(public.is_admin());

create table if not exists public.store_delivery_settings (
  id boolean primary key default true check(id),
  email_enabled boolean not null default false,
  whatsapp_enabled boolean not null default false
);
insert into public.store_delivery_settings(id) values(true) on conflict do nothing;
alter table public.store_delivery_settings enable row level security;
revoke all on public.store_delivery_settings from public,anon,authenticated;
grant select,update on public.store_delivery_settings to authenticated;
drop policy if exists delivery_admin on public.store_delivery_settings;
create policy delivery_admin on public.store_delivery_settings for all to authenticated using(public.is_admin()) with check(public.is_admin());

create or replace function public.send_order_update() returns trigger
language plpgsql security definer set search_path='' as $$
declare prefs public.store_delivery_settings%rowtype; token text;
begin
  if new.info->'alerts' is distinct from 'true'::jsonb then return new; end if;
  if tg_op='UPDATE' and old.status=new.status then return new; end if;
  select * into prefs from public.store_delivery_settings where id;
  if not found or not(prefs.email_enabled or prefs.whatsapp_enabled) then return new; end if;
  select decrypted_secret into token from vault.decrypted_secrets where name='x_store_delivery_v1';
  if token is null then return new; end if;
  perform net.http_post(
    url:='https://x-official.vercel.app/api/notify',
    headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||token),
    body:=jsonb_build_object('schema','public','table','orders','type',tg_op,
      'record',jsonb_build_object('no',new.no,'status',new.status,'id',new.id,
      'info',jsonb_build_object('alerts',true,'country',new.info->>'country',
        'email',case when prefs.email_enabled then new.info->>'email' end,
        'phone',case when prefs.whatsapp_enabled then new.info->>'phone' end))),
    timeout_milliseconds:=10000);
  return new;
exception when others then
  raise warning 'Order notification enqueue failed (%)',sqlstate;
  return new;
end $$;
revoke all on function public.send_order_update() from public,anon,authenticated;
drop trigger if exists x_order_updates on public.orders;
create trigger x_order_updates after insert or update of status on public.orders
for each row execute function public.send_order_update();
notify pgrst,'reload schema';
