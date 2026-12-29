-- 1. 중복 보유 상품 안전 집계 및 유니크 인덱스 생성
with ranked as (
  select
    ctid,
    first_value(ctid) over (
      partition by class_id, product_id, member_id
      order by acquired_at asc, ctid asc
    ) as keep_ctid,
    sum(quantity) over (partition by class_id, product_id, member_id) as total_qty,
    max(acquired_at) over (partition by class_id, product_id, member_id) as latest_acquired_at,
    row_number() over (
      partition by class_id, product_id, member_id
      order by acquired_at asc, ctid asc
    ) as rn
  from public.owned_items
),
updated as (
  update public.owned_items o
     set quantity = r.total_qty,
         acquired_at = r.latest_acquired_at
    from ranked r
   where o.ctid = r.ctid
     and r.rn = 1
     and r.total_qty > 0
  returning o.class_id, o.product_id, o.member_id
)
delete from public.owned_items o
 using ranked r
where o.ctid = r.ctid
  and r.rn > 1;

create unique index if not exists owned_items_class_product_member_idx
  on public.owned_items(class_id, product_id, member_id);

-- 2. RPC 요청 멱등성 기록 테이블(사용자/종류/내용 일치 검증용)
create table if not exists public.rpc_idempotency_keys (
  class_id uuid not null references public.classes(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  operation text not null,
  request_key text not null,
  payload_hash text not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (class_id, operation, request_key)
);

alter table public.rpc_idempotency_keys enable row level security;
revoke all on public.rpc_idempotency_keys from public, anon, authenticated;

-- 3. 구매 RPC: 동일 요청 키 재시도 시 기존 성공 결과 반환, 불일치 시 거부
create or replace function public.purchase_product(target_product uuid, request_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  buyer public.class_members%rowtype;
  product public.shop_products%rowtype;
  account_row public.accounts%rowtype;
  ledger_id uuid;
  idem_row public.rpc_idempotency_keys%rowtype;
  expected_hash text;
  result_payload jsonb;
begin
  if actor is null then
    raise exception '로그인해 주세요.' using errcode = '42501';
  end if;
  if request_key is null or char_length(request_key) > 128 or btrim(request_key) = '' then
    raise exception '요청 키가 필요합니다.';
  end if;

  select m.* into buyer
    from public.class_members m
    join public.shop_products p on p.class_id = m.class_id
   where p.id = target_product
     and m.user_id = actor
     and m.is_active
     and m.role = 'student';
  if buyer.id is null then
    raise exception '이 학급의 학생 계정으로 로그인해 주세요.';
  end if;

  expected_hash := encode(
    extensions.digest(convert_to(actor::text || ':' || target_product::text, 'UTF8'), 'sha256'),
    'hex'
  );

  perform pg_advisory_xact_lock(hashtextextended('purchase_product:' || buyer.class_id::text || ':' || request_key, 0));

  select k.* into idem_row
    from public.rpc_idempotency_keys k
   where k.class_id = buyer.class_id
     and k.operation = 'purchase_product'
     and k.request_key = purchase_product.request_key;

  if found then
    if idem_row.actor_id <> actor or idem_row.payload_hash <> expected_hash then
      raise exception '요청 키 정보가 이전 요청과 일치하지 않습니다.' using errcode = '22023';
    end if;
    return idem_row.response;
  end if;

  -- Requests committed by versions prior to the response cache must not post twice.
  if exists (select 1 from public.ledger_entries l
    where l.class_id = buyer.class_id and l.idempotency_key = request_key) then
    raise exception '이전 버전에서 이미 처리된 요청입니다.' using errcode = '23505';
  end if;

  if not exists (
    select 1 from public.class_features f where f.class_id = buyer.class_id and f.shop_enabled
  ) then
    raise exception '이 학급에서는 상점을 사용하지 않습니다.';
  end if;

  select * into product
    from public.shop_products
   where id = target_product and class_id = buyer.class_id and is_active
     for update;
  if product.id is null then
    raise exception '판매 중인 상품이 아닙니다.';
  end if;

  select * into account_row
    from public.accounts
   where member_id = buyer.id and class_id = buyer.class_id
     for update;
  if account_row.id is null then
    raise exception '계좌를 찾을 수 없습니다.';
  end if;
  if account_row.balance < product.price then
    raise exception '잔액이 부족합니다.';
  end if;
  if product.stock is not null and product.stock < 1 then
    raise exception '재고가 없습니다.';
  end if;

  update public.accounts
     set balance = balance - product.price
   where id = account_row.id;

  if product.stock is not null then
    update public.shop_products
       set stock = stock - 1
     where id = product.id;
  end if;

  insert into public.ledger_entries(class_id, account_id, amount, entry_type, reason, idempotency_key, created_by)
  values (
    buyer.class_id,
    account_row.id,
    -product.price,
    'purchase',
    product.name || ' 구매',
    'purchase:' || request_key,
    actor
  )
  returning id into ledger_id;

  insert into public.owned_items(class_id, product_id, member_id, quantity)
  values (buyer.class_id, product.id, buyer.id, 1)
  on conflict (class_id, product_id, member_id)
  do update set quantity = public.owned_items.quantity + 1, acquired_at = now();

  insert into public.audit_events(class_id, actor_id, event_type, summary, details)
  values (
    buyer.class_id,
    actor,
    'shop.purchase',
    product.name || ' 구매',
    jsonb_build_object('ledger_id', ledger_id)
  );

  result_payload := jsonb_build_object(
    'ledger_id', ledger_id,
    'balance', account_row.balance - product.price,
    'remaining_stock', case when product.stock is null then null else product.stock - 1 end
  );

  insert into public.rpc_idempotency_keys(class_id, actor_id, operation, request_key, payload_hash, response)
  values (buyer.class_id, actor, 'purchase_product', request_key, expected_hash, result_payload);

  return result_payload;
end;
$$;
revoke all on function public.purchase_product(uuid, text) from public, anon;
grant execute on function public.purchase_product(uuid, text) to authenticated;

-- 4. 보상 지급 RPC: 멱등성 재시도 지원
create or replace function public.grant_reward(
  target_member uuid,
  reward_amount bigint,
  reward_reason text,
  request_key text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  member_row public.class_members%rowtype;
  account_row public.accounts%rowtype;
  idem_row public.rpc_idempotency_keys%rowtype;
  expected_hash text;
  next_balance bigint;
  clean_reason text := btrim(reward_reason);
  result_payload jsonb;
begin
  if actor is null then
    raise exception '로그인해 주세요.' using errcode = '42501';
  end if;
  if request_key is null or char_length(request_key) > 128 or btrim(request_key) = '' then
    raise exception '요청 키가 필요합니다.';
  end if;

  select * into member_row from public.class_members where id = target_member and role = 'student' and is_active;
  if member_row.id is null or not public.is_class_teacher(member_row.class_id) then
    raise exception '교사 권한이 없습니다.' using errcode = '42501';
  end if;
  if reward_amount is null or reward_amount < 1 or clean_reason is null or char_length(clean_reason) not between 1 and 240 then
    raise exception '보상 금액이나 사유를 확인해 주세요.';
  end if;

  expected_hash := encode(
    extensions.digest(
      convert_to(actor::text || ':' || target_member::text || ':' || reward_amount::text || ':' || clean_reason, 'UTF8'),
      'sha256'
    ),
    'hex'
  );

  perform pg_advisory_xact_lock(hashtextextended('grant_reward:' || member_row.class_id::text || ':' || request_key, 0));

  select k.* into idem_row
    from public.rpc_idempotency_keys k
   where k.class_id = member_row.class_id
     and k.operation = 'grant_reward'
     and k.request_key = grant_reward.request_key;

  if found then
    if idem_row.actor_id <> actor or idem_row.payload_hash <> expected_hash then
      raise exception '요청 키 정보가 이전 요청과 일치하지 않습니다.' using errcode = '22023';
    end if;
    return idem_row.response;
  end if;

  -- Requests committed by versions prior to the response cache must not post twice.
  if exists (select 1 from public.ledger_entries l
    where l.class_id = member_row.class_id and l.idempotency_key = request_key) then
    raise exception '이전 버전에서 이미 처리된 요청입니다.' using errcode = '23505';
  end if;

  select * into account_row
    from public.accounts
   where member_id = member_row.id and class_id = member_row.class_id
     for update;
  if account_row.id is null then
    raise exception '계좌를 찾을 수 없습니다.';
  end if;

  next_balance := account_row.balance + reward_amount;
  update public.accounts set balance = next_balance where id = account_row.id;

  insert into public.ledger_entries(class_id, account_id, amount, entry_type, reason, idempotency_key, created_by)
  values (member_row.class_id, account_row.id, reward_amount, 'reward', clean_reason, 'reward:' || request_key, actor);

  insert into public.audit_events(class_id, actor_id, event_type, summary, details)
  values (
    member_row.class_id,
    actor,
    'account.reward',
    clean_reason,
    jsonb_build_object('member_id', target_member, 'amount', reward_amount)
  );

  result_payload := jsonb_build_object('balance', next_balance);
  insert into public.rpc_idempotency_keys(class_id, actor_id, operation, request_key, payload_hash, response)
  values (member_row.class_id, actor, 'grant_reward', request_key, expected_hash, result_payload);

  return result_payload;
end;
$$;
revoke all on function public.grant_reward(uuid, bigint, text, text) from public, anon;
grant execute on function public.grant_reward(uuid, bigint, text, text) to authenticated;

-- 5. 다중 학급 송금 RPC: 학급 ID 명시 + 교착 방지 잠금 순서 + 멱등성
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
   where id = target_member and class_id = target_class and is_active;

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

  perform pg_advisory_xact_lock(hashtextextended('transfer_stars:' || target_class::text || ':' || request_key, 0));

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

-- 기존 취약/모호한 transfer_stars(uuid, bigint, text) 실행 권한 차단
revoke all on function public.transfer_stars(uuid, bigint, text) from public, anon, authenticated;

-- 6. 예약 작업: 재시도 간격(backoff), 최대 재시도(5회), 미지원 타입 실패 처리
alter table public.queued_jobs
  add column if not exists max_attempts integer not null default 5 check (max_attempts >= 1);

create or replace function public.process_due_jobs(batch_limit integer default 100)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  work public.queued_jobs%rowtype;
  target_account_id uuid;
  amount_value bigint;
  inserted_count integer;
  stats_json jsonb;
  applied integer := 0;
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated') then
    raise exception '작업 처리 권한이 없습니다.' using errcode = '42501';
  end if;

  for work in
    select * from public.queued_jobs
     where status in ('pending', 'failed')
       and attempts < max_attempts
       and run_after <= now()
     order by run_after, created_at
     for update skip locked limit greatest(1, least(batch_limit, 500))
  loop
    update public.queued_jobs
       set status = 'processing', attempts = attempts + 1, last_error = null
     where id = work.id;

    begin
      if work.job_type in ('salary', 'interest', 'tax') then
        target_account_id := (work.payload->>'account_id')::uuid;
        amount_value := (work.payload->>'amount')::bigint;
        if target_account_id is null or amount_value is null or amount_value = 0 then
          raise exception '페이로드(account_id, amount)가 올바르지 않습니다.';
        end if;

        insert into public.ledger_entries(class_id, account_id, amount, entry_type, reason, idempotency_key)
        values (
          work.class_id,
          target_account_id,
          amount_value,
          case work.job_type when 'salary' then 'salary' when 'interest' then 'reward' else 'tax' end,
          coalesce(work.payload->>'reason', work.job_type),
          'job:' || work.id::text
        )
        on conflict (class_id, idempotency_key) do nothing;

        get diagnostics inserted_count = row_count;
        if inserted_count > 0 then
          update public.accounts
             set balance = balance + amount_value
           where id = target_account_id and class_id = work.class_id and balance + amount_value >= 0;
          if not found then
            raise exception '계좌가 없거나 잔액이 부족합니다.';
          end if;
        end if;

        stats_json := jsonb_build_object('applied_at', now(), 'account_id', target_account_id, 'amount', amount_value);
      elsif work.job_type = 'statistics' then
        select jsonb_build_object(
          'computed_at', now(),
          'total_balance', coalesce(sum(balance), 0),
          'account_count', count(*)
        )
          into stats_json
          from public.accounts
         where class_id = work.class_id;
      else
        raise exception '지원하지 않는 예약 작업 유형입니다: %', work.job_type;
      end if;

      update public.queued_jobs
         set status = 'completed', processed_at = now(), result = stats_json
       where id = work.id;

      insert into public.audit_events(class_id, event_type, summary, details)
      values (work.class_id, 'queue.completed', work.job_type || ' 예약 작업 완료', jsonb_build_object('job_id', work.id));
    exception when others then
      update public.queued_jobs
         set status = 'failed',
             run_after = now() + (least(60, power(2, greatest(1, attempts)))::text || ' minutes')::interval,
             last_error = left(sqlerrm, 500)
       where id = work.id;
      insert into public.audit_events(class_id, event_type, summary, details)
      values (
        work.class_id,
        'queue.failed',
        work.job_type || ' 예약 작업 실패',
        jsonb_build_object('job_id', work.id, 'error', left(sqlerrm, 240))
      );
    end;

    applied := applied + 1;
  end loop;

  return applied;
end;
$$;
