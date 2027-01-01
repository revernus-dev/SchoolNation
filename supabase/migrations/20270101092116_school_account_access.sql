-- Owner enrollment is an operator action, never an email hardcoded into the app.
create schema school_auth;
revoke all on schema school_auth from public, anon, authenticated;
create table school_auth.owners (
  user_id uuid primary key references auth.users(id) on delete cascade,
  verified_email text not null unique
);
create table school_auth.student_ids (
  member_id uuid primary key,
  class_id uuid not null,
  login text not null check (login ~ '^[a-z0-9]{1,16}$'),
  unique (class_id, login),
  foreign key (member_id, class_id) references public.class_members(id, class_id) on delete cascade
);
revoke all on all tables in schema school_auth from public, anon, authenticated;
alter table school_auth.owners enable row level security;
alter table school_auth.student_ids enable row level security;

alter table public.classes add column student_code text
  generated always as (upper(left(replace(id::text, '-', ''), 10))) stored unique;
-- Membership and role assignment go through trusted functions.
revoke insert, update, delete on public.class_members from public, anon, authenticated;
revoke update on public.classes from public, anon, authenticated;
grant update(name, currency_name, timezone) on public.classes to authenticated;
revoke execute on function public.join_class_by_invite(text,text),
  public.create_student_invite(uuid) from public, anon, authenticated;

create function school_auth.access_flags()
returns table (teacher boolean, master boolean)
language sql stable security definer set search_path = '' as $$
  with caller as (
    select exists(select 1 from school_auth.owners o
      where o.user_id=u.id and o.verified_email=lower(u.email)) as owner_match,
      (exists(select 1 from auth.identities i where i.user_id=u.id
         and i.provider='google' and lower(i.identity_data->>'email')=lower(u.email)
         and i.identity_data->>'email_verified'='true')
       and exists(select 1 from jsonb_array_elements(auth.jwt()->'amr') a
         where a->>'method'='oauth')) as google
    from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null
      and u.deleted_at is null and (u.banned_until is null or u.banned_until < now())
      and u.raw_app_meta_data->>'school_class' is null
  )
  select exists(select 1 from caller where google or owner_match),
         exists(select 1 from caller where google and owner_match);
$$;
revoke all on function school_auth.access_flags() from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_class(class_name text, class_currency text DEFAULT '별'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  new_class_id uuid;
  new_member_id uuid;
begin
  if not (select teacher from school_auth.access_flags()) then raise exception '교사 계정으로 로그인해 주세요.' using errcode = '42501'; end if;
  if char_length(trim(class_name)) not between 1 and 80 or char_length(trim(class_currency)) not between 1 and 16 then
    raise exception '학급 이름과 화폐 이름을 확인해 주세요.';
  end if;
  insert into public.classes(name, currency_name, created_by)
  values (trim(class_name), trim(class_currency), (select auth.uid())) returning id into new_class_id;
  insert into public.class_members(class_id, user_id, role, nickname)
  values (new_class_id, (select auth.uid()), 'teacher', '담임 선생님') returning id into new_member_id;
  insert into public.accounts(class_id, member_id, balance) values (new_class_id, new_member_id, 0);
  insert into public.class_features(class_id) values (new_class_id);
  insert into public.audit_events(class_id, actor_id, event_type, summary)
  values (new_class_id, (select auth.uid()), 'class.created', '학급 공간을 만들었습니다.');
  return new_class_id;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.is_class_teacher(target_class uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select (select teacher from school_auth.access_flags()) and exists (
    select 1 from public.class_members m
    where m.class_id = target_class and m.user_id = (select auth.uid())
      and m.role = 'teacher' and m.is_active
  );
$function$
;
revoke all on function public.create_class(text,text) from public, anon;
grant execute on function public.create_class(text,text) to authenticated;

create function public.school_access(target_class uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  flags record;
  result jsonb;
begin
  select * into flags from school_auth.access_flags();
  result := jsonb_build_object('teacher',flags.teacher,'master',flags.master);
  if flags.master then
    result := result || jsonb_build_object('classes',(select count(*) from public.classes),
      'students',(select count(*) from school_auth.student_ids));
  end if;
  if target_class is not null and public.is_class_teacher(target_class) then
    result := result || jsonb_build_object(
      'code',(select student_code from public.classes where id=target_class),
      'roster',coalesce((select jsonb_agg(jsonb_build_object(
        'login',s.login,'nickname',m.nickname) order by s.login)
        from school_auth.student_ids s join public.class_members m on m.id=s.member_id
        where s.class_id=target_class and m.is_active and m.role='student'),'[]'::jsonb));
  end if;
  return result;
end;
$$;
revoke all on function public.school_access(uuid) from public, anon;
grant execute on function public.school_access(uuid) to authenticated;

-- Only the Edge Function may resolve a managed identity. A lost response after
-- Auth creation can be retried without silently resetting an enrolled student.
create function public.school_student_target(actor uuid, room uuid, student text, operation text, nickname text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  code text;
  student_uid uuid;
  member uuid;
  assigned uuid;
begin
  if student is null or student !~ '^[a-z0-9]{1,16}$' or operation not in ('lookup','enroll','reset') then
    raise exception 'Invalid student request';
  end if;
  select c.student_code into strict code from public.classes c
    join public.class_members t on t.class_id=c.id
    where c.id=room and t.role='teacher' and t.is_active and t.user_id=actor for update of c,t;
  select u.id into student_uid from auth.users u
    where u.email=lower(code)||'.'||student||'@students.schoolnation.invalid'
      and u.raw_app_meta_data->>'school_class'=room::text
      and u.raw_app_meta_data->>'school_login'=student
      and u.deleted_at is null and u.email_confirmed_at is not null;
  select m.user_id into assigned from school_auth.student_ids s
    join public.class_members m on m.id=s.member_id
    where s.class_id=room and s.login=student and m.role='student' and m.is_active;
  if operation='reset' then
    if assigned is null or assigned is distinct from student_uid then raise exception 'Not a managed student'; end if;
    return assigned;
  end if;
  if exists(select 1 from school_auth.student_ids where class_id=room and login=student)
    or exists(select 1 from public.class_members where user_id=student_uid)
    or (select count(*) from school_auth.student_ids where class_id=room) >= 60 then
    raise exception 'Student already assigned or class full';
  end if;
  if operation='lookup' then return student_uid; end if;
  if operation is distinct from 'enroll' or student_uid is null or nickname is null
    or char_length(trim(nickname)) not between 1 and 32 then raise exception 'Invalid enrollment'; end if;
  insert into public.class_members(class_id,user_id,role,nickname)
    values (room,student_uid,'student',trim(nickname)) returning id into member;
  insert into school_auth.student_ids(member_id,class_id,login) values (member,room,student);
  insert into public.accounts(class_id,member_id,balance) values (room,member,0);
  insert into public.audit_events(class_id,actor_id,event_type,summary)
    values(room,actor,'student.issued','학생 계정을 발급했습니다.');
  return student_uid;
end;
$$;
revoke all on function public.school_student_target(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.school_student_target(uuid,uuid,text,text,text) to service_role;
