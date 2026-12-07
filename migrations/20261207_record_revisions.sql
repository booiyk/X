-- Revisi produk/arsip untuk menolak penyimpanan draft yang sudah kedaluwarsa.
-- Data, kebijakan akses, dan definisi admin lama dipertahankan.
begin;

do $$
begin
  if to_regclass('public.products') is null or to_regclass('public.archive') is null then
    raise exception 'skema awal X belum tersedia untuk revisi editor';
  end if;
  if exists (
    select 1 from pg_attribute a
    left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid in (to_regclass('public.products'),to_regclass('public.archive'))
      and a.attname='revision' and not a.attisdropped
      and (a.atttypid <> 'uuid'::regtype or not a.attnotnull
        or pg_get_expr(d.adbin,d.adrelid) is distinct from 'gen_random_uuid()')
  ) then
    raise exception 'kolom revision kustom tidak kompatibel; tinjau sebelum migrasi';
  end if;
end;
$$;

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

notify pgrst, 'reload schema';
commit;
