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

-- ============================================================
-- ส่วนที่ 2: เชื่อมสัญญาระหว่างบัญชีเจ้าหนี้กับลูกหนี้ (รันต่อจากส่วนบน)
-- ============================================================
alter table public.debtbook_loans
  add column if not exists counterparty_id uuid references auth.users (id) on delete set null,
  add column if not exists invite_code text unique;
alter table public.debtbook_payments
  add column if not exists status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'rejected'));
create index if not exists debtbook_loans_cp_idx on public.debtbook_loans (counterparty_id);

-- บทบาทของผู้ใช้ปัจจุบันในสัญญา: solo (ยังไม่เชื่อม), creditor, debtor หรือ null (ไม่เกี่ยวข้อง)
create or replace function public.debtbook_my_role(l_id text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when l.user_id = auth.uid() then
      case when l.counterparty_id is null then 'solo' when l.data->>'kind' = 'lend' then 'creditor' else 'debtor' end
    when l.counterparty_id = auth.uid() then
      case when l.data->>'kind' = 'lend' then 'debtor' else 'creditor' end
  end
  from public.debtbook_loans l where l.id = l_id
$$;

-- รับคำเชิญด้วยรหัส (ใช้ได้ครั้งเดียว)
create or replace function public.debtbook_join(code text) returns text
language plpgsql security definer set search_path = public as $$
declare lid text;
begin
  if auth.uid() is null or code is null or length(trim(code)) < 6 then return null; end if;
  perform set_config('debtbook.joining', '1', true);
  update public.debtbook_loans set counterparty_id = auth.uid(), invite_code = null, updated_at = now()
    where invite_code = upper(trim(code)) and counterparty_id is null and user_id <> auth.uid()
    returning id into lid;
  return lid;
end $$;

create or replace function public.debtbook_leave(l_id text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.debtbook_loans set counterparty_id = null, updated_at = now()
    where id = l_id and counterparty_id = auth.uid();
  return found;
end $$;

revoke execute on function public.debtbook_my_role(text), public.debtbook_join(text), public.debtbook_leave(text) from public, anon;
grant execute on function public.debtbook_my_role(text), public.debtbook_join(text), public.debtbook_leave(text) to authenticated;

-- เจ้าของสัญญาใส่บัญชีคนอื่นเป็นคู่สัญญาเองไม่ได้ ต้องผ่านรหัสเชิญเท่านั้น
create or replace function public.debtbook_guard_counterparty() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.counterparty_id is not null and new.counterparty_id is distinct from old.counterparty_id
     and coalesce(current_setting('debtbook.joining', true), '') <> '1' then
    raise exception 'counterparty can only be set with an invite code';
  end if;
  return new;
end $$;
drop trigger if exists debtbook_guard_counterparty on public.debtbook_loans;
create trigger debtbook_guard_counterparty before update on public.debtbook_loans
  for each row execute function public.debtbook_guard_counterparty();

drop policy if exists "debtbook own loans" on public.debtbook_loans;
drop policy if exists "debtbook loans read" on public.debtbook_loans;
drop policy if exists "debtbook loans insert" on public.debtbook_loans;
drop policy if exists "debtbook loans update" on public.debtbook_loans;
drop policy if exists "debtbook loans delete" on public.debtbook_loans;
create policy "debtbook loans read" on public.debtbook_loans for select to authenticated
  using (user_id = (select auth.uid()) or counterparty_id = (select auth.uid()));
create policy "debtbook loans insert" on public.debtbook_loans for insert to authenticated
  with check (user_id = (select auth.uid()) and counterparty_id is null);
create policy "debtbook loans update" on public.debtbook_loans for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "debtbook loans delete" on public.debtbook_loans for delete to authenticated
  using (user_id = (select auth.uid()));

-- ลูกหนี้แจ้งชำระได้เฉพาะสถานะรอยืนยัน เจ้าหนี้เป็นผู้ยืนยัน
drop policy if exists "debtbook own payments" on public.debtbook_payments;
drop policy if exists "debtbook payments read" on public.debtbook_payments;
drop policy if exists "debtbook payments insert" on public.debtbook_payments;
drop policy if exists "debtbook payments update" on public.debtbook_payments;
drop policy if exists "debtbook payments delete" on public.debtbook_payments;
create policy "debtbook payments read" on public.debtbook_payments for select to authenticated
  using (public.debtbook_my_role(loan_id) is not null);
create policy "debtbook payments insert" on public.debtbook_payments for insert to authenticated
  with check (user_id = (select auth.uid()) and (
    public.debtbook_my_role(loan_id) in ('solo', 'creditor')
    or (public.debtbook_my_role(loan_id) = 'debtor' and status = 'pending')));
create policy "debtbook payments update" on public.debtbook_payments for update to authenticated
  using (public.debtbook_my_role(loan_id) in ('solo', 'creditor') or (user_id = (select auth.uid()) and status = 'pending'))
  with check (public.debtbook_my_role(loan_id) in ('solo', 'creditor') or (user_id = (select auth.uid()) and status = 'pending'));
create policy "debtbook payments delete" on public.debtbook_payments for delete to authenticated
  using (public.debtbook_my_role(loan_id) in ('solo', 'creditor') or (user_id = (select auth.uid()) and status = 'pending'));

-- ไฟล์เก็บในโฟลเดอร์ชื่อรหัสสัญญา ทั้งสองฝ่ายเปิดดูและอัปโหลดได้ ลบได้เฉพาะคนอัปโหลด
drop policy if exists "debtbook loan files read" on storage.objects;
create policy "debtbook loan files read" on storage.objects for select to authenticated
  using (bucket_id = 'debtbook' and public.debtbook_my_role((storage.foldername(name))[1]) is not null);
drop policy if exists "debtbook loan files insert" on storage.objects;
create policy "debtbook loan files insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'debtbook' and public.debtbook_my_role((storage.foldername(name))[1]) is not null);
drop policy if exists "debtbook loan files delete" on storage.objects;
create policy "debtbook loan files delete" on storage.objects for delete to authenticated
  using (bucket_id = 'debtbook' and owner_id = (select auth.uid())::text and public.debtbook_my_role((storage.foldername(name))[1]) is not null);

-- ============================================================
-- ส่วนที่ 3: จำกัดการใช้ AI อ่านสัญญา (10 ครั้งต่อวันต่อบัญชี)
-- ============================================================
create table if not exists public.debtbook_ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null default current_date,
  n int not null default 0,
  primary key (user_id, day)
);
alter table public.debtbook_ai_usage enable row level security;
create or replace function public.debtbook_ai_use() returns boolean
language plpgsql security definer set search_path = public as $$
declare cnt int;
begin
  if auth.uid() is null then return false; end if;
  insert into public.debtbook_ai_usage (user_id, day, n) values (auth.uid(), current_date, 1)
    on conflict (user_id, day) do update set n = public.debtbook_ai_usage.n + 1
    returning n into cnt;
  return cnt <= 10;
end $$;
revoke execute on function public.debtbook_ai_use() from public, anon;
grant execute on function public.debtbook_ai_use() to authenticated;
