create table public.economy_policy(
 class_id uuid primary key references public.classes on delete cascade,
 income int not null default 0 check(income between 0 and 50),
 sales int not null default 0 check(sales between 0 and 50),
 interest int not null default 0 check(interest between 0 and 10),
 automatic boolean not null default false, paid date, failure text
);
create table public.jobs(
 id uuid primary key default gen_random_uuid(), class_id uuid references public.classes on delete cascade,
 title text not null check(length(trim(title)) between 1 and 60),
 duties text not null check(length(trim(duties)) between 1 and 240),
 wage int not null check(wage between 1 and 1000000),
 worker uuid, closed boolean not null default false,
 unique(id,class_id),foreign key(worker,class_id) references public.class_members(id,class_id)
);
create table public.applications(
 class_id uuid not null, job uuid not null, member uuid not null, primary key(job,member),
 foreign key(job,class_id) references public.jobs(id,class_id) on delete cascade,
 foreign key(member,class_id) references public.class_members(id,class_id) on delete cascade
);
create table public.savings(
 class_id uuid not null,member uuid primary key, principal bigint not null default 0 check(principal>=0),
 installment int not null default 0 check(installment between 0 and 1000000),
 foreign key(member,class_id) references public.class_members(id,class_id) on delete cascade
);
do $$declare t text;begin
 foreach t in array array['jobs','applications','savings','economy_policy'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public, anon, authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 end loop;
end$$;
create policy job_read on public.jobs for select to authenticated using(public.is_class_member(class_id));
create policy policy_read on public.economy_policy for select to authenticated using(public.is_class_member(class_id));
create policy application_read on public.applications for select to authenticated using(public.is_class_teacher(class_id) or exists(select from public.class_members m where m.id=member and m.user_id=auth.uid() and m.is_active));
create policy savings_read on public.savings for select to authenticated using(public.is_class_teacher(class_id) or exists(select from public.class_members m where m.id=member and m.user_id=auth.uid() and m.is_active));

-- Scheduled entries have no interactive actor.
alter table public.nation_journal alter column actor drop not null;
create function public.book_public(c uuid,k text,n bigint,why text) returns void
language plpgsql set search_path='' as $$
declare rid uuid:=gen_random_uuid(); b bigint;
begin
 if n=0 then return; end if;
 insert into public.national_treasury_accounts(class_id) values(c) on conflict do nothing;
 update public.national_treasury_accounts set balance=balance+n,updated_at=now()
 where class_id=c and balance+n>=0 returning balance into b;
 if not found then raise exception '국고가 부족해요. 화폐 발행 후 다시 정산해 주세요.'; end if;
 insert into public.nation_journal(class_id,request_id,actor,command) values(c,rid,auth.uid(),jsonb_build_object('op',k));
 insert into public.treasury_entries(class_id,request_id,kind,amount,reason,balance) values(c,rid,k,n,why,b);
end$$;
revoke all on function public.book_public(uuid,text,bigint,text) from public,anon,authenticated;

-- Price includes tax. Only collect on an actual purchase insertion.
create function public.collect_sales() returns trigger language plpgsql security definer set search_path='' as $$
declare rate int;
begin
 select p.sales into rate from public.economy_policy p join public.class_features f using(class_id)
 where p.class_id=new.class_id and f.tax_enabled and f.economy_enabled;
 if rate>0 then perform public.book_public(new.class_id,'sales',(-new.amount*rate)/(100+rate),'상점 소비세'); end if;
 return new;
end$$;
create trigger collect_sales after insert on public.ledger_entries for each row when(new.entry_type='purchase') execute function public.collect_sales();

create function public.wallet(c uuid,m uuid,n bigint,k text,why text) returns void language plpgsql set search_path='' as $$
declare a uuid;
begin
 if n=0 then return; end if;
 update public.accounts set balance=balance+n where class_id=c and member_id=m and balance+n>=0 returning id into a;
 if not found then raise exception '계좌나 잔액을 확인해 주세요.';end if;
 insert into public.ledger_entries(class_id,account_id,amount,entry_type,reason,idempotency_key,created_by)
 values(c,a,n,k,why,'economy:'||gen_random_uuid(),auth.uid());
end$$;
revoke all on function public.wallet(uuid,uuid,bigint,text,text) from public,anon,authenticated;

create function public.settle_week(c uuid) returns void language plpgsql set search_path='' as $$
declare p public.economy_policy; f public.class_features; r record; w date:=date_trunc('week',now() at time zone 'Asia/Seoul')::date;
 gross bigint:=0; taxes bigint:=0; costs bigint:=0; tax bigint; earn bigint;
begin
 select * into strict p from public.economy_policy where class_id=c for update;
 select * into strict f from public.class_features where class_id=c;
 if not f.economy_enabled or p.paid>=w then raise exception '경제 기능이 꺼져 있거나 이번 주 정산을 마쳤어요.'; end if;
 for r in select a.member_id m,coalesce(s.principal,0) savings,s.installment,
 case when f.jobs_enabled then coalesce((select sum(wage) from public.jobs j where j.worker=a.member_id and j.class_id=c and not closed),0) else 0 end wage
 from public.accounts a join public.class_members u on u.id=a.member_id left join public.savings s on s.member=u.id
 where a.class_id=c and u.is_active and u.role='student' order by a.id for update of a loop
 tax:=case when f.tax_enabled then r.wage*p.income/100 else 0 end;
 earn:=r.savings*p.interest/100;
 gross:=gross+r.wage; taxes:=taxes+tax; costs:=costs+earn;
 perform public.wallet(c,r.m,r.wage,'salary','주급');
 perform public.wallet(c,r.m,-tax,'tax','소득세');
 perform public.wallet(c,r.m,earn,'reward','예금 이자');
 if r.installment>0 and exists(select from public.accounts where member_id=r.m and balance>=r.installment) then
 perform public.wallet(c,r.m,-r.installment,'adjustment','정기 적금');
 update public.savings set principal=principal+r.installment where member=r.m;
 end if;
 end loop;
 perform public.book_public(c,'salary',-gross,'주급 총액');
 perform public.book_public(c,'income',taxes,'소득세');
 perform public.book_public(c,'interest',-costs,'예금 이자');
 update public.economy_policy set paid=w,failure=null where class_id=c;
end$$;
revoke all on function public.settle_week(uuid) from public,anon,authenticated;

create function public.run_weekly(d date default (now() at time zone 'Asia/Seoul')::date) returns void language plpgsql security definer set search_path='' as $$
declare c uuid;
begin
 if extract(isodow from d)<5 then return; end if;
 for c in select p.class_id from public.economy_policy p join public.class_features f using(class_id)
 where automatic and economy_enabled and (paid is null or paid<date_trunc('week',d::timestamp)::date)
 order by p.class_id for update of p skip locked loop
 begin perform public.settle_week(c);
 exception when others then update public.economy_policy set failure='정산 실패 · 국고와 계좌를 확인하고 다시 시도해 주세요.' where class_id=c;
 end;
 end loop;
end$$;
revoke all on function public.run_weekly(date) from public,anon,authenticated;
select cron.schedule('schoolnation-weekly','0 11 * * 0,5,6','select public.run_weekly()');

create function public.economy_action(target_class uuid,request_id uuid,cmd jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare c uuid:=target_class; op text:=cmd->>'op'; u public.class_members; f public.class_features;
 prior public.nation_journal; n int:=(cmd->>'amount')::int; j uuid:=(cmd->>'job')::uuid; m uuid:=(cmd->>'member')::uuid;
begin
 select * into u from public.class_members where class_id=c and user_id=auth.uid() and is_active;
 if not found then raise exception '소속 학급을 확인하세요.' using errcode='42501';end if;
 select * into strict f from public.class_features where class_id=c;
 insert into public.economy_policy(class_id) values(c) on conflict do nothing;
 perform 1 from public.economy_policy where class_id=c for update;
 select * into prior from public.nation_journal h where h.class_id=c and h.request_id=$2;
 if found then
 if prior.actor=auth.uid() and prior.command=cmd then return;end if;
 raise exception '다른 요청입니다.' using errcode='22023';
 end if;
 if not f.economy_enabled or (op in ('post','hire','close','apply') and not f.jobs_enabled) then raise exception '기능이 꺼져 있어요.';end if;
 insert into public.nation_journal(class_id,request_id,actor,command) values(c,$2,auth.uid(),cmd);
 if op='apply' and u.role='student' then
 perform 1 from public.jobs where class_id=c and id=j and not closed and worker is null;
 if not found then raise exception '마감된 공고예요.'; end if;
 insert into public.applications values(c,j,u.id);
 elsif op in ('save','withdraw','plan') and u.role='student' then
 if n is null or n not between 0 and 1000000 or (op<>'plan' and n=0) then raise exception '금액을 확인하세요.'; end if;
 insert into public.savings(class_id,member) values(c,u.id) on conflict do nothing;
 if op='plan' then update public.savings set installment=n where member=u.id;
 else
 if op='withdraw' then n:=-n;end if;
 update public.savings set principal=principal+n where member=u.id and principal+n>=0;
 if not found then raise exception '예금이 부족해요.'; end if;
 perform public.wallet(c,u.id,-n,'adjustment',case when n>0 then '예금 입금' else '예금 출금' end);
 end if;
 elsif u.role<>'teacher' then raise exception '교사 전용입니다.' using errcode='42501';
 elsif op='policy' then
 update public.economy_policy set income=(cmd->>'income')::int,sales=(cmd->>'sales')::int,interest=(cmd->>'interest')::int,automatic=(cmd->>'automatic')::boolean where class_id=c;
 elsif op='post' then insert into public.jobs(class_id,title,duties,wage) values(c,cmd->>'title',cmd->>'duties',n);
 elsif op='hire' then
 update public.jobs set worker=m where id=j and class_id=c and worker is null and not closed and exists(select from public.applications a join public.class_members b on b.id=a.member where a.job=j and a.member=m and b.is_active and b.role='student');
 if not found then raise exception '지원자를 확인해 주세요.';end if;
 elsif op='close' then
 update public.jobs set closed=true where id=j and class_id=c and not closed;
 if not found then raise exception '공고를 확인해 주세요.';end if;
 elsif op='pay' then perform public.settle_week(c);
 else raise exception '지원하지 않는 요청입니다.';end if;
end$$;
revoke all on function public.economy_action(uuid,uuid,jsonb) from public,anon;
grant execute on function public.economy_action(uuid,uuid,jsonb) to authenticated;
create function public.fiscal_totals(target_class uuid) returns table(kind text,total bigint)
language sql stable security definer set search_path='' as $$
 select e.kind,sum(e.amount)::bigint from public.treasury_entries e
 where e.class_id=target_class and public.is_class_member(target_class) group by e.kind
$$;
revoke all on function public.fiscal_totals(uuid) from public,anon;
grant execute on function public.fiscal_totals(uuid) to authenticated;
