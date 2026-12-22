-- Rekening dan QRIS toko untuk pembayaran manual. Aman dijalankan ulang.
-- Terapkan setelah 20261225_checkout.sql. Izin shop_profile tidak berubah:
-- semua pengunjung dapat membaca, hanya admin yang dapat mengubah.
begin;
alter table public.shop_profile
 add column if not exists bank_name text,
 add column if not exists bank_number text,
 add column if not exists bank_holder text,
 add column if not exists qris_url text;
alter table public.shop_profile drop constraint if exists shop_profile_bank_check;
alter table public.shop_profile add constraint shop_profile_bank_check check(
 (bank_name is null and bank_number is null and bank_holder is null)
 or (bank_name is not null and bank_number is not null and bank_holder is not null
  and length(trim(bank_name)) between 2 and 60 and length(trim(bank_holder)) between 2 and 90
  and bank_number ~ '^[0-9]{6,20}$'));
alter table public.shop_profile drop constraint if exists shop_profile_qris_check;
alter table public.shop_profile add constraint shop_profile_qris_check check(
 qris_url is null or (length(qris_url)<=1000 and qris_url ~ '^https://[^[:space:]/?#@]+/[^[:space:]]+$'));
notify pgrst,'reload schema';
commit;
