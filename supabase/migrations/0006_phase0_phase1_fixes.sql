-- 2. 국고 직접 수정 차단(조회만 허용, 변동은 SECURITY DEFINER RPC 경유)
drop policy if exists "teachers manage treasury" on public.national_treasury_accounts;
revoke insert, update, delete on public.national_treasury_accounts from authenticated;

-- 3. transfer_stars_in_class: 수신자 role = 'student' 검증 + 동시 요청 멱등성 재시도 보완
create or replace function public.transfer_stars_in_class(
  target_class uuid,
  target_member uuid,
  transfer_amount bigint,
  request_key text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  sender public.class_members%rowtype;
  recipient public.class_members%rowtype;
  sender_account public.accounts%rowtype;
  recipient_account public.accounts%rowtype;
  idem_row public.rpc_idempotency_keys%rowtype;
  expected_hash text;
  first_id uuid;
  second_id uuid;
  result_payload jsonb;
begin
  if actor is null then
    raise exception '로그인해 주세요.' using errcode = '42501';
  end if;
  if request_key is null or char_length(request_key) > 128 or btrim(request_key) = '' or transfer_amount is null or transfer_amount < 1 then
    raise exception '송금 정보나 요청 키를 확인해 주세요.';
  end if;

  select * into sender
    from public.class_members
   where class_id = target_class and user_id = actor and role = 'student' and is_active;
  select * into recipient
    from public.class_members
   where id = target_member and class_id = target_class and role = 'student' and is_active;

  if sender.id is null or recipient.id is null or sender.id = recipient.id then
    raise exception '같은 학급의 다른 학생만 선택할 수 있습니다.';
  end if;

  expected_hash := encode(
    extensions.digest(
      convert_to(actor::text || ':' || target_class::text || ':' || target_member::text || ':' || transfer_amount::text, 'UTF8'),
      'sha256'
    ),
    'hex'
  );

  -- 동일 (class_id, operation, request_key) 직렬화
  perform pg_advisory_xact_lock(
    hashtextextended('transfer_stars:' || target_class::text || ':' || request_key, 0)
  );

  select k.* into idem_row
    from public.rpc_idempotency_keys k
   where k.class_id = target_class
     and k.operation = 'transfer_stars'
     and k.request_key = transfer_stars_in_class.request_key;

  if found then
    if idem_row.actor_id <> actor or idem_row.payload_hash <> expected_hash then
      raise exception '요청 키 정보가 이전 요청과 일치하지 않습니다.' using errcode = '22023';
    end if;
    return idem_row.response;
  end if;

  if not exists (
    select 1 from public.class_features f where f.class_id = target_class and f.transfers_enabled
  ) then
    raise exception '학생 간 송금이 꺼져 있습니다.';
  end if;

  select * into sender_account from public.accounts where class_id = target_class and member_id = sender.id;
  select * into recipient_account from public.accounts where class_id = target_class and member_id = recipient.id;
  if sender_account.id is null or recipient_account.id is null then
    raise exception '계좌를 찾을 수 없습니다.';
  end if;

  first_id := least(sender_account.id, recipient_account.id);
  second_id := greatest(sender_account.id, recipient_account.id);
  perform 1 from public.accounts where id = first_id for update;
  perform 1 from public.accounts where id = second_id for update;

  select * into sender_account from public.accounts where id = sender_account.id;
  select * into recipient_account from public.accounts where id = recipient_account.id;

  if sender_account.balance < transfer_amount then
    raise exception '잔액이 부족합니다.';
  end if;

  update public.accounts set balance = balance - transfer_amount where id = sender_account.id;
  update public.accounts set balance = balance + transfer_amount where id = recipient_account.id;

  insert into public.ledger_entries(class_id, account_id, amount, entry_type, reason, idempotency_key, created_by)
  values (target_class, sender_account.id, -transfer_amount, 'transfer_out', '학생 간 송금', 'transfer:' || request_key || ':out', actor);

  insert into public.ledger_entries(class_id, account_id, amount, entry_type, reason, idempotency_key, created_by)
  values (target_class, recipient_account.id, transfer_amount, 'transfer_in', '학생 간 송금 받음', 'transfer:' || request_key || ':in', actor);

  insert into public.audit_events(class_id, actor_id, event_type, summary, details)
  values (
    target_class,
    actor,
    'account.transfer',
    '학생 간 송금',
    jsonb_build_object('from', sender.id, 'to', recipient.id, 'amount', transfer_amount)
  );

  result_payload := jsonb_build_object(
    'sender_balance', sender_account.balance - transfer_amount
  );

  insert into public.rpc_idempotency_keys(class_id, actor_id, operation, request_key, payload_hash, response)
  values (target_class, actor, 'transfer_stars', request_key, expected_hash, result_payload);

  return result_payload;
end;
$$;
revoke all on function public.transfer_stars_in_class(uuid, uuid, bigint, text) from public, anon;
grant execute on function public.transfer_stars_in_class(uuid, uuid, bigint, text) to authenticated;

-- 4. apply_nation_preset: 모든 플래그를 명시적으로 초기화해 프리셋 전환 시 잔류 방지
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
      economy_enabled = true, jobs_enabled = true, transfers_enabled = false, shop_enabled = true,
      tax_enabled = false, investing_enabled = false, writing_enabled = false, boards_enabled = true,
      legislature_enabled = false, executive_enabled = false, judiciary_enabled = false,
      election_enabled = false, audit_enabled = false, press_enabled = false,
      enterprises_enabled = false, real_estate_enabled = false, updated_at = now()
    where class_id = target_class;
  elsif preset = 'democracy' then
    update public.class_features set
      economy_enabled = true, jobs_enabled = true, transfers_enabled = false, shop_enabled = true,
      tax_enabled = true, investing_enabled = false, writing_enabled = false, boards_enabled = true,
      election_enabled = true, legislature_enabled = true,
      executive_enabled = false, judiciary_enabled = false, audit_enabled = false, press_enabled = false,
      enterprises_enabled = false, real_estate_enabled = false, updated_at = now()
    where class_id = target_class;
  elsif preset = 'nation' then
    update public.class_features set
      economy_enabled = true, jobs_enabled = true, transfers_enabled = false, shop_enabled = true,
      tax_enabled = true, investing_enabled = false, writing_enabled = false, boards_enabled = true,
      election_enabled = true, legislature_enabled = true, executive_enabled = true,
      judiciary_enabled = true, audit_enabled = true, press_enabled = false,
      enterprises_enabled = false, real_estate_enabled = false, updated_at = now()
    where class_id = target_class;
  elsif preset = 'full_simulation' then
    update public.class_features set
      economy_enabled = true, jobs_enabled = true, transfers_enabled = true, shop_enabled = true,
      tax_enabled = true, investing_enabled = true, writing_enabled = true, boards_enabled = true,
      legislature_enabled = true, executive_enabled = true, judiciary_enabled = true,
      election_enabled = true, audit_enabled = true, press_enabled = true,
      enterprises_enabled = true, real_estate_enabled = true, updated_at = now()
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
