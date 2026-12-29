-- Keep office history and public money behind a single audited write path.
revoke all on public.nation_profiles, public.nation_institutions, public.citizen_positions,
 public.citizen_position_history, public.national_treasury_accounts from public, anon, authenticated;
grant select on public.nation_profiles, public.nation_institutions, public.citizen_positions,
 public.citizen_position_history, public.national_treasury_accounts to authenticated;

create table public.nation_journal (
 class_id uuid references public.classes on delete cascade,
 request_id uuid not null, actor uuid not null, command jsonb not null,
 created_at timestamptz not null default clock_timestamp(),
 primary key(class_id,request_id)
);
alter table public.nation_journal enable row level security;
revoke all on public.nation_journal from public,anon,authenticated;

create table public.treasury_entries (
 class_id uuid not null, request_id uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 amount bigint not null check(amount<>0), reason text not null check(length(reason) between 1 and 160),
 kind text not null, institution text, balance bigint not null,
 primary key(class_id,request_id),
 foreign key(class_id,request_id) references public.nation_journal on delete cascade
);
alter table public.treasury_entries enable row level security;
revoke all on public.treasury_entries from public,anon,authenticated;
grant select on public.treasury_entries to authenticated;
create policy treasury_read on public.treasury_entries for select to authenticated using(public.is_class_member(class_id));
create index on public.treasury_entries(class_id,created_at desc);

create function public.manage_nation(target_class uuid, request_id uuid, cmd jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
 op text := cmd->>'op';
 previous public.nation_journal;
 pos public.citizen_positions;
 dept public.nation_institutions;
 t public.national_treasury_accounts;
 n bigint;
 label text := nullif(trim(cmd->>'name'),'');
begin
 if auth.uid() is null or not public.is_class_teacher(target_class) then
   raise exception '교사만 변경할 수 있어요.' using errcode='42501';
 end if;
 insert into public.national_treasury_accounts(class_id) values(target_class) on conflict do nothing;
 select * into strict t from public.national_treasury_accounts where class_id=target_class for update;
 select * into previous from public.nation_journal j where j.class_id=target_class and j.request_id=$2;
 if found then
   if previous.actor=auth.uid() and previous.command=cmd then return; end if;
   raise exception '요청 내용이 달라요.' using errcode='22023';
 end if;
 insert into public.nation_journal(class_id,request_id,actor,command) values(target_class,$2,auth.uid(),cmd);
 if op='profile' then
   insert into public.nation_profiles(class_id,nation_name,flag_code,motto,constitution)
   values(target_class,label,cmd->>'flag',nullif(trim(cmd->>'motto'),''),nullif(trim(cmd->>'law'),''))
   on conflict(class_id) do update set nation_name=excluded.nation_name,flag_code=excluded.flag_code,
     motto=excluded.motto,constitution=excluded.constitution,updated_at=now();
 elsif op='create' then
   insert into public.nation_institutions(class_id,code,name,branch)
   values(target_class,replace($2::text,'-',''),label,cmd->>'branch');
 elsif op='end' then
   update public.citizen_positions set is_active=false
    where id=(cmd->>'id')::uuid and class_id=target_class and is_active returning * into strict pos;
 elsif op in ('appoint','rename','allocate','return','issue','recall') then
   if op not in ('issue','recall') then
     select * into dept from public.nation_institutions
      where class_id=target_class and id=(cmd->>'dept')::uuid and is_active for update;
     if not found then raise exception '기관을 확인해 주세요.'; end if;
   end if;
   if op='rename' then
     update public.nation_institutions set name=label where id=dept.id;
   elsif op='appoint' then
     perform 1 from public.class_members where id=(cmd->>'member')::uuid and class_id=target_class
       and role='student' and is_active for share;
     if not found or (cmd->>'start')::date > (cmd->>'end')::date then raise exception '학생과 임기를 확인해 주세요.'; end if;
     insert into public.citizen_positions(class_id,institution_id,member_id,title,duties,term_start,term_end)
     values(target_class,dept.id,(cmd->>'member')::uuid,label,cmd->>'duties',(cmd->>'start')::date,(cmd->>'end')::date)
     returning * into pos;
   else
     n:=(cmd->>'amount')::bigint;
     if n is null or n not between 1 and 1000000 then raise exception '금액을 확인해 주세요.'; end if;
     if op in ('allocate','recall') then n:=-n; end if;
     if t.balance+n<0 or (op='return' and dept.budget_balance<n) then raise exception '잔액이 부족해요.'; end if;
     if dept.id is not null then
       update public.nation_institutions set budget_balance=budget_balance-n where id=dept.id;
     end if;
     update public.national_treasury_accounts set balance=balance+n,updated_at=now(),
       issued_total=issued_total+case when op='issue' then n else 0 end,
       recalled_total=recalled_total+case when op='recall' then -n else 0 end where class_id=target_class;
     insert into public.treasury_entries(class_id,request_id,amount,kind,reason,institution,balance)
       values(target_class,$2,n,op,trim(cmd->>'reason'),dept.name,t.balance+n);
   end if;
 else raise exception '지원하지 않는 요청입니다.';
 end if;
 if op in ('appoint','end') then
   insert into public.citizen_position_history(class_id,position_id,member_id,action,actor_id)
   values(target_class,pos.id,pos.member_id,case when op='end' then 'ended' else 'assigned' end,auth.uid());
 end if;
 insert into public.audit_events(class_id,actor_id,event_type,summary,details)
 values(target_class,auth.uid(),'nation.'||op,'학급국가 운영 변경',jsonb_build_object('request_id',$2));
end;
$$;
revoke all on function public.manage_nation(uuid,uuid,jsonb) from public,anon;
grant execute on function public.manage_nation(uuid,uuid,jsonb) to authenticated;
