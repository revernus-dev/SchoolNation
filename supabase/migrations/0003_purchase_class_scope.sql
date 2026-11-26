-- Resolve the buyer in the class that owns the requested product.
create or replace function public.purchase_product(target_product uuid, request_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  buyer public.class_members%rowtype;
  product public.shop_products%rowtype;
  account_row public.accounts%rowtype;
  ledger_id uuid;
begin
  select m.* into buyer
  from public.class_members m
  join public.shop_products p on p.class_id = m.class_id
  where p.id = target_product
    and m.user_id = (select auth.uid())
    and m.is_active and m.role = 'student';
  if buyer.id is null then raise exception '이 학급의 학생 계정으로 로그인해 주세요.'; end if;
  if not exists(select 1 from public.class_features f where f.class_id = buyer.class_id and f.shop_enabled) then
    raise exception '이 학급에서는 상점을 사용하지 않습니다.';
  end if;
  select * into product from public.shop_products where id = target_product and class_id = buyer.class_id and is_active for update;
  if product.id is null then raise exception '판매 중인 상품이 아닙니다.'; end if;
  select * into account_row from public.accounts where member_id = buyer.id and class_id = buyer.class_id for update;
  if account_row.id is null then raise exception '계좌를 찾을 수 없습니다.'; end if;
  if account_row.balance < product.price then raise exception '잔액이 부족합니다.'; end if;
  if product.stock is not null and product.stock < 1 then raise exception '재고가 없습니다.'; end if;
  if exists(select 1 from public.ledger_entries where class_id = buyer.class_id and idempotency_key = request_key) then
    raise exception '이미 처리된 요청입니다.' using errcode = '23505';
  end if;
  update public.accounts set balance = balance - product.price where id = account_row.id;
  if product.stock is not null then update public.shop_products set stock = stock - 1 where id = product.id; end if;
  insert into public.ledger_entries(class_id, account_id, amount, entry_type, reason, idempotency_key, created_by)
  values (buyer.class_id, account_row.id, -product.price, 'purchase', product.name || ' 구매', request_key, (select auth.uid())) returning id into ledger_id;
  insert into public.owned_items(class_id, product_id, member_id, quantity)
  values (buyer.class_id, product.id, buyer.id, 1);
  insert into public.audit_events(class_id, actor_id, event_type, summary, details)
  values (buyer.class_id, (select auth.uid()), 'shop.purchase', product.name || ' 구매', jsonb_build_object('ledger_id', ledger_id));
  return jsonb_build_object('ledger_id', ledger_id, 'balance', account_row.balance - product.price, 'remaining_stock', case when product.stock is null then null else product.stock - 1 end);
end;
$$;
revoke all on function public.purchase_product(uuid, text) from public, anon;
grant execute on function public.purchase_product(uuid, text) to authenticated;

-- A teacher reward updates one account and appends its immutable ledger record in one transaction.
