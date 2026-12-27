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

-- ============================================================
-- ส่วนที่ 4: ตรวจสลิปและยืนยันรายการชำระอัตโนมัติ (เจ้าหนี้เปิดเองรายสัญญา)
-- ============================================================
alter table public.debtbook_loans
  add column if not exists auto_confirm boolean not null default false,
  add column if not exists payee_name text;
alter table public.debtbook_payments
  add column if not exists slip_ref text,
  add column if not exists slip_hash text;
-- สลิปใบเดียวกันใช้ซ้ำไม่ได้ ไม่ว่าสัญญาไหน เว้นแต่รายการเดิมถูกปฏิเสธ
create unique index if not exists debtbook_pay_slip_ref_uq on public.debtbook_payments (slip_ref) where slip_ref is not null and status <> 'rejected';
create unique index if not exists debtbook_pay_slip_hash_uq on public.debtbook_payments (slip_hash) where slip_hash is not null and status <> 'rejected';

create or replace function public.debtbook_guard_counterparty() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.counterparty_id is not null and new.counterparty_id is distinct from old.counterparty_id
     and coalesce(current_setting('debtbook.joining', true), '') <> '1' then
    raise exception 'counterparty can only be set with an invite code';
  end if;
  if (new.auto_confirm is distinct from old.auto_confirm or new.payee_name is distinct from old.payee_name)
     and coalesce(current_setting('debtbook.auto', true), '') <> '1' then
    raise exception 'auto confirm can only be changed by the creditor';
  end if;
  return new;
end $$;

create or replace function public.debtbook_set_auto(l_id text, enable boolean, payee text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if public.debtbook_my_role(l_id) is distinct from 'creditor' then return false; end if;
  if enable and coalesce(trim(payee), '') = '' then return false; end if;
  perform set_config('debtbook.auto', '1', true);
  update public.debtbook_loans set auto_confirm = enable, payee_name = nullif(trim(payee), ''), updated_at = now() where id = l_id;
  return true;
end $$;

create or replace function public.debtbook_norm_name(x text) returns text
language sql immutable as $$
  select lower(regexp_replace(regexp_replace(coalesce(x, ''), '^\s*(นางสาว|นาย|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.|บจก\.?|บริษัท|หจก\.?|mr\.?|mrs\.?|ms\.?|miss)\s*', '', 'i'), '[[:space:][:punct:]]', '', 'g'))
$$;

-- ลูกหนี้เรียกหลังแจ้งชำระ: สลิปผ่านทุกข้อจึงยืนยันและตัดยอด ไม่ผ่านก็รอเจ้าหนี้ตามเดิม
-- หมายเหตุ: ข้อมูลสลิปอ่านในเครื่องของลูกหนี้ ไม่ได้ตรวจกับธนาคาร
create or replace function public.debtbook_auto_confirm(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p public.debtbook_payments; l public.debtbook_loans; s jsonb; reasons text[] := array[]::text[];
  amt numeric; sdate date; a text; b text;
begin
  select * into p from public.debtbook_payments where id = p_id;
  if not found or p.user_id is distinct from auth.uid() then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if public.debtbook_my_role(p.loan_id) is distinct from 'debtor' or p.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  select * into l from public.debtbook_loans where id = p.loan_id;
  if not l.auto_confirm then return jsonb_build_object('ok', false, 'code', 'off'); end if;
  s := p.data->'slipInfo';
  begin
    if jsonb_typeof(p.data->'slip') is distinct from 'object' then reasons := array_append(reasons, 'ไม่มีรูปสลิป'::text); end if;
    if s is null or coalesce(s->>'refFromQR', '') <> 'true' or length(coalesce(p.slip_ref, '')) < 8 then reasons := array_append(reasons, 'ไม่พบ QR สำหรับตรวจสอบบนสลิป'::text); end if;
    amt := nullif(s->>'amount', '')::numeric;
    if amt is null or abs(amt - (p.data->>'amount')::numeric) > 0.01 then reasons := array_append(reasons, 'ยอดเงินในสลิปไม่ตรงกับยอดที่แจ้ง'::text); end if;
    sdate := nullif(s->>'date', '')::date;
    if sdate is null or sdate < current_date - 7 or sdate > current_date + 1 then reasons := array_append(reasons, 'วันที่ในสลิปอ่านไม่ได้ หรือเก่าเกิน 7 วัน'::text); end if;
    a := public.debtbook_norm_name(l.payee_name); b := public.debtbook_norm_name(s->>'to');
    if length(a) < 3 or length(b) < 3 or not (position(left(a, 5) in b) > 0 or position(left(b, 5) in a) > 0) then reasons := array_append(reasons, 'ชื่อผู้รับเงินในสลิปไม่ตรงกับชื่อบัญชีของเจ้าหนี้'::text); end if;
  exception when others then
    reasons := array_append(reasons, 'ข้อมูลที่อ่านจากสลิปไม่ครบ'::text);
  end;
  if coalesce(array_length(reasons, 1), 0) = 0 then
    update public.debtbook_payments set status = 'confirmed', updated_at = now(),
      data = data || jsonb_build_object('auto', jsonb_build_object('at', now(), 'by', 'slip')) where id = p_id;
    return jsonb_build_object('ok', true);
  end if;
  return jsonb_build_object('ok', false, 'code', 'failed', 'reasons', to_jsonb(reasons));
end $$;

revoke execute on function public.debtbook_set_auto(text, boolean, text), public.debtbook_auto_confirm(text) from public, anon;
grant execute on function public.debtbook_set_auto(text, boolean, text), public.debtbook_auto_confirm(text) to authenticated;

-- ============================================================
-- ส่วนที่ 5: รายการชำระและสลิปเป็นหลักฐานของคนที่บันทึก
-- อีกฝ่ายเปลี่ยนได้แค่สถานะ (ยืนยัน/ไม่ผ่าน) แก้เนื้อหา เปลี่ยนสลิป หรือลบไม่ได้
-- ============================================================
create or replace function public.debtbook_guard_payment() returns trigger
language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null and auth.uid() is distinct from old.user_id
     and (new.data is distinct from old.data or new.slip_ref is distinct from old.slip_ref or new.slip_hash is distinct from old.slip_hash
          or new.user_id is distinct from old.user_id or new.loan_id is distinct from old.loan_id) then
    raise exception 'only the person who recorded this payment can change its details';
  end if;
  return new;
end $$;
drop trigger if exists debtbook_guard_payment on public.debtbook_payments;
create trigger debtbook_guard_payment before update on public.debtbook_payments
  for each row execute function public.debtbook_guard_payment();

drop policy if exists "debtbook payments delete" on public.debtbook_payments;
create policy "debtbook payments delete" on public.debtbook_payments for delete to authenticated
  using (user_id = (select auth.uid()) and (public.debtbook_my_role(loan_id) in ('solo', 'creditor') or status = 'pending'));

-- ============================================================
-- ส่วนที่ 6: ช่องทางติดต่อที่คู่สัญญา (คนที่เชื่อมด้วยรหัสเชิญ) กรอกเอง
-- ============================================================
alter table public.debtbook_loans add column if not exists cp_contact jsonb;
-- (ฟังก์ชัน debtbook_guard_counterparty ต้องมีเงื่อนไขกัน cp_contact ด้วย ดู migration debtbook_counterparty_contact)
create or replace function public.debtbook_set_contact(l_id text, phone text, line text, facebook text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('debtbook.contact', '1', true);
  update public.debtbook_loans
    set cp_contact = jsonb_build_object('phone', left(coalesce(trim(phone), ''), 120), 'line', left(coalesce(trim(line), ''), 120), 'facebook', left(coalesce(trim(facebook), ''), 200)), updated_at = now()
    where id = l_id and counterparty_id = auth.uid();
  return found;
end $$;
revoke execute on function public.debtbook_set_contact(text, text, text, text) from public, anon;
grant execute on function public.debtbook_set_contact(text, text, text, text) to authenticated;

-- ============================================================
-- ส่วนที่ 7: เหตุผลที่ไม่อนุมัติสลิป, ประวัติการแก้ไขสัญญา + การรับทราบ, พร้อมเพย์ของคู่สัญญา
-- ============================================================
alter table public.debtbook_payments add column if not exists reject_reason text;
alter table public.debtbook_payments drop constraint if exists debtbook_payments_reason_len;
alter table public.debtbook_payments add constraint debtbook_payments_reason_len check (reject_reason is null or char_length(reject_reason) <= 300);

create table if not exists public.debtbook_loan_changes (
  id bigint generated always as identity primary key,
  loan_id text not null references public.debtbook_loans(id) on delete cascade,
  user_id uuid not null,
  at timestamptz not null default now(),
  changes jsonb not null,
  ack_at timestamptz,
  ack_by uuid
);
create index if not exists debtbook_loan_changes_loan on public.debtbook_loan_changes(loan_id, at desc);
alter table public.debtbook_loan_changes enable row level security;
drop policy if exists "debtbook changes read" on public.debtbook_loan_changes;
create policy "debtbook changes read" on public.debtbook_loan_changes for select to authenticated
  using (public.debtbook_my_role(loan_id) is not null);
-- ไม่มี policy เขียน: บันทึกได้ผ่าน trigger เท่านั้น แก้หรือลบจากแอพไม่ได้

create or replace function public.debtbook_log_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text; ch jsonb := '{}'::jsonb;
begin
  if old.counterparty_id is null or new.counterparty_id is null or new.data is not distinct from old.data then return new; end if;
  foreach k in array array['kind','name','ownerName','principal','rate','mode','agreed','term','startDate','firstDue','plans','files','closed'] loop
    if (old.data -> k) is distinct from (new.data -> k) then
      ch := ch || jsonb_build_object(k, jsonb_build_array(coalesce(old.data -> k, 'null'::jsonb), coalesce(new.data -> k, 'null'::jsonb)));
    end if;
  end loop;
  if ch <> '{}'::jsonb then
    insert into public.debtbook_loan_changes(loan_id, user_id, changes) values (new.id, coalesce(auth.uid(), new.user_id), ch);
  end if;
  return new;
end $$;
revoke execute on function public.debtbook_log_change() from public, anon, authenticated;
drop trigger if exists debtbook_log_change on public.debtbook_loans;
create trigger debtbook_log_change after update on public.debtbook_loans for each row execute function public.debtbook_log_change();

create or replace function public.debtbook_ack_changes(l_id text) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if public.debtbook_my_role(l_id) is null then return 0; end if;
  update public.debtbook_loan_changes set ack_at = now(), ack_by = auth.uid()
    where loan_id = l_id and ack_at is null and user_id <> auth.uid();
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.debtbook_ack_changes(text) from public, anon;
grant execute on function public.debtbook_ack_changes(text) to authenticated;

drop function if exists public.debtbook_set_contact(text, text, text, text);
create or replace function public.debtbook_set_contact(l_id text, phone text, line text, facebook text, promptpay text default '') returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('debtbook.contact', '1', true);
  update public.debtbook_loans
    set cp_contact = jsonb_build_object('phone', left(coalesce(trim(phone), ''), 120), 'line', left(coalesce(trim(line), ''), 120), 'facebook', left(coalesce(trim(facebook), ''), 200),
                                        'promptpay', left(regexp_replace(coalesce(promptpay, ''), '\D', '', 'g'), 15)), updated_at = now()
    where id = l_id and counterparty_id = auth.uid();
  return found;
end $$;
revoke execute on function public.debtbook_set_contact(text, text, text, text, text) from public, anon;
grant execute on function public.debtbook_set_contact(text, text, text, text, text) to authenticated;
