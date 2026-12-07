-- Migrasi khusus Tampilan untuk database yang sudah memakai skema X.
-- Verifikasi dahulu di development/test; definisi admin dan data lama dipertahankan.
begin;

do $$
begin
  if to_regclass('public.site') is null or to_regprocedure('public.is_admin()') is null then
    raise exception 'skema awal X belum tersedia: public.site dan public.is_admin() diperlukan';
  end if;
end;
$$;

-- Client lama harus memuat ulang aplikasi dan memakai RPC satu slot.
drop policy if exists "admin tampilan" on public.site;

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

notify pgrst, 'reload schema';
commit;
