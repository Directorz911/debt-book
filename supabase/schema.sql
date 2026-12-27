-- สมุดเจ้าหนี้ ลูกหนี้: โครงสร้างฐานข้อมูล Supabase
-- รันทั้งไฟล์ใน SQL Editor ครั้งเดียว (รันซ้ำได้)

create table if not exists public.debtbook_loans (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists public.debtbook_payments (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  loan_id text not null references public.debtbook_loans (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists debtbook_loans_user_idx on public.debtbook_loans (user_id);
create index if not exists debtbook_payments_user_idx on public.debtbook_payments (user_id);
create index if not exists debtbook_payments_loan_idx on public.debtbook_payments (loan_id);

-- แต่ละบัญชีเห็นและแก้ได้เฉพาะข้อมูลของตัวเอง
alter table public.debtbook_loans enable row level security;
alter table public.debtbook_payments enable row level security;
drop policy if exists "debtbook own loans" on public.debtbook_loans;
create policy "debtbook own loans" on public.debtbook_loans for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "debtbook own payments" on public.debtbook_payments;
create policy "debtbook own payments" on public.debtbook_payments for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ที่เก็บไฟล์สัญญาและสลิป (ส่วนตัว) ไฟล์อยู่ในโฟลเดอร์ชื่อเดียวกับ user id
insert into storage.buckets (id, name, public) values ('debtbook', 'debtbook', false) on conflict (id) do nothing;
drop policy if exists "debtbook read own" on storage.objects;
create policy "debtbook read own" on storage.objects for select to authenticated
  using (bucket_id = 'debtbook' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "debtbook insert own" on storage.objects;
create policy "debtbook insert own" on storage.objects for insert to authenticated
  with check (bucket_id = 'debtbook' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "debtbook update own" on storage.objects;
create policy "debtbook update own" on storage.objects for update to authenticated
  using (bucket_id = 'debtbook' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "debtbook delete own" on storage.objects;
create policy "debtbook delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'debtbook' and (storage.foldername(name))[1] = (select auth.uid())::text);
