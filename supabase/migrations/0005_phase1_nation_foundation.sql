-- 1. 국가 프로필 및 프리셋 메타데이터
create table if not exists public.nation_profiles (
  class_id uuid primary key references public.classes(id) on delete cascade,
  nation_name text not null check (char_length(nation_name) between 1 and 80),
  currency_symbol text not null default '✦' check (char_length(currency_symbol) between 1 and 8),
  flag_code text not null default 'KR-EDU' check (char_length(flag_code) between 1 and 32),
  motto text not null default '함께 만들고 함께 지키는 우리 반 나라',
  constitution text not null default '제1조 모든 시민은 존중받으며, 규칙은 함께 정하고 함께 지킨다.',
  governance_mode text not null default 'republic' check (governance_mode in ('republic', 'assembly', 'council')),
  preset_key text not null default 'economy' check (preset_key in ('economy', 'democracy', 'nation', 'full_simulation')),
  term_start date,
  term_end date,
  updated_at timestamptz not null default now()
);

-- 2. 국가기관 / 부서 (행정부, 입법부, 사법부, 선관위, 감사원, 신문사 등)
create table if not exists public.nation_institutions (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  branch text not null check (branch in ('executive', 'legislature', 'judiciary', 'election', 'audit', 'press', 'custom')),
  code text not null check (char_length(code) between 1 and 32),
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '',
  budget_balance bigint not null default 0 check (budget_balance >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint nation_institutions_id_class_id_key unique (id, class_id),
  unique (class_id, code)
);

-- 3. 시민 다중 직책 및 권한 범위
create table if not exists public.citizen_positions (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null,
  member_id uuid not null,
  institution_id uuid not null,
  title text not null check (char_length(title) between 1 and 60),
  duties text not null default '',
  appointment_type text not null default 'appointed' check (appointment_type in ('elected', 'appointed', 'volunteer')),
  permissions jsonb not null default '[]'::jsonb,
  salary_amount bigint not null default 0 check (salary_amount >= 0),
  term_start date not null default current_date,
  term_end date,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, class_id, member_id),
  foreign key (member_id, class_id) references public.class_members(id, class_id) on delete cascade,
  foreign key (institution_id, class_id) references public.nation_institutions(id, class_id) on delete cascade
);

-- 4. 직책 변경 이력
create table if not exists public.citizen_position_history (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  position_id uuid not null,
  member_id uuid not null,
  action text not null check (action in ('assigned', 'updated', 'ended', 'renewed')),
  reason text not null default '',
  actor_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (position_id, class_id, member_id) references public.citizen_positions(id, class_id, member_id) on delete cascade
);

-- 5. 국고 계좌 (세입·세출·예산 배정 기준)
create table if not exists public.national_treasury_accounts (
  class_id uuid primary key references public.classes(id) on delete cascade,
  balance bigint not null default 0 check (balance >= 0),
  issued_total bigint not null default 0 check (issued_total >= 0),
  recalled_total bigint not null default 0 check (recalled_total >= 0),
  updated_at timestamptz not null default now()
);

-- 6. 국가 기능 확장 플래그 (기존 class_features 보존)
alter table public.class_features
  add column if not exists legislature_enabled boolean not null default false,
  add column if not exists executive_enabled boolean not null default false,
  add column if not exists judiciary_enabled boolean not null default false,
  add column if not exists election_enabled boolean not null default false,
  add column if not exists audit_enabled boolean not null default false,
  add column if not exists press_enabled boolean not null default false,
  add column if not exists enterprises_enabled boolean not null default false,
  add column if not exists real_estate_enabled boolean not null default false;

-- RLS 활성화
alter table public.nation_profiles enable row level security;
alter table public.nation_institutions enable row level security;
alter table public.citizen_positions enable row level security;
alter table public.citizen_position_history enable row level security;
alter table public.national_treasury_accounts enable row level security;

create policy "members read nation profiles" on public.nation_profiles
  for select to authenticated using (public.is_class_member(class_id));
create policy "teachers manage nation profiles" on public.nation_profiles
  for all to authenticated using (public.is_class_teacher(class_id)) with check (public.is_class_teacher(class_id));

create policy "members read institutions" on public.nation_institutions
  for select to authenticated using (public.is_class_member(class_id));
create policy "teachers manage institutions" on public.nation_institutions
  for all to authenticated using (public.is_class_teacher(class_id)) with check (public.is_class_teacher(class_id));

create policy "members read citizen positions" on public.citizen_positions
  for select to authenticated using (public.is_class_member(class_id));
create policy "teachers manage citizen positions" on public.citizen_positions
  for all to authenticated using (public.is_class_teacher(class_id)) with check (public.is_class_teacher(class_id));

create policy "members read position history" on public.citizen_position_history
  for select to authenticated using (public.is_class_member(class_id));
create policy "teachers write position history" on public.citizen_position_history
  for insert to authenticated with check (public.is_class_teacher(class_id));

create policy "members read treasury" on public.national_treasury_accounts
  for select to authenticated using (public.is_class_member(class_id));
create policy "teachers manage treasury" on public.national_treasury_accounts
  for all to authenticated using (public.is_class_teacher(class_id)) with check (public.is_class_teacher(class_id));

grant select on public.nation_profiles, public.nation_institutions, public.citizen_positions,
  public.citizen_position_history, public.national_treasury_accounts to authenticated;
grant insert, update, delete on public.nation_profiles, public.nation_institutions,
  public.citizen_positions, public.national_treasury_accounts to authenticated;
grant insert on public.citizen_position_history to authenticated;

-- 7. 프리셋 적용 RPC (비활성화 시 기존 데이터 삭제 없음)
create or replace function public.apply_nation_preset(target_class uuid, preset text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_class_teacher(target_class) then
    raise exception '교사 권한이 없습니다.' using errcode = '42501';
  end if;

  insert into public.national_treasury_accounts(class_id)
  values (target_class)
  on conflict (class_id) do nothing;

  if preset = 'economy' then
    update public.class_features set
      economy_enabled = true, jobs_enabled = true, shop_enabled = true,
      legislature_enabled = false, executive_enabled = false, judiciary_enabled = false,
      election_enabled = false, audit_enabled = false, press_enabled = false,
      enterprises_enabled = false, real_estate_enabled = false
    where class_id = target_class;
  elsif preset = 'democracy' then
    update public.class_features set
      economy_enabled = true, jobs_enabled = true, shop_enabled = true, tax_enabled = true,
      election_enabled = true, legislature_enabled = true,
      executive_enabled = false, judiciary_enabled = false, audit_enabled = false, press_enabled = false
    where class_id = target_class;
  elsif preset = 'nation' then
    update public.class_features set
      economy_enabled = true, jobs_enabled = true, shop_enabled = true, tax_enabled = true,
      election_enabled = true, legislature_enabled = true, executive_enabled = true,
      judiciary_enabled = true, audit_enabled = true
    where class_id = target_class;
  elsif preset = 'full_simulation' then
    update public.class_features set
      economy_enabled = true, jobs_enabled = true, transfers_enabled = true, shop_enabled = true,
      tax_enabled = true, investing_enabled = true, legislature_enabled = true,
      executive_enabled = true, judiciary_enabled = true, election_enabled = true,
      audit_enabled = true, press_enabled = true, enterprises_enabled = true, real_estate_enabled = true
    where class_id = target_class;
  else
    raise exception '알 수 없는 프리셋입니다: %', preset;
  end if;

  insert into public.nation_profiles(class_id, nation_name, preset_key)
  select id, name, preset from public.classes where id = target_class
  on conflict (class_id) do update set preset_key = excluded.preset_key, updated_at = now();

  insert into public.audit_events(class_id, actor_id, event_type, summary, details)
  values (target_class, (select auth.uid()), 'nation.preset_applied', '국가 운영 프리셋 적용', jsonb_build_object('preset', preset));
end;
$$;
revoke all on function public.apply_nation_preset(uuid, text) from public, anon;
grant execute on function public.apply_nation_preset(uuid, text) to authenticated;
