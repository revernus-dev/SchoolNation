create table public.class_invites (
  token_hash bytea primary key,
  class_id uuid not null references public.classes(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '7 days'),
  redeemed_at timestamptz
);

alter table public.class_invites enable row level security;
revoke all on public.class_invites from public, anon, authenticated;

create function public.create_student_invite(target_class uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if not public.is_class_teacher(target_class) then
    raise exception '이 학급의 교사만 초대할 수 있어요.' using errcode = '42501';
  end if;

  insert into public.class_invites(token_hash, class_id, created_by)
  values (extensions.digest(token, 'sha256'), target_class, auth.uid());
  return token;
end;
$$;

create function public.join_class_by_invite(invite_token text, student_nickname text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  invite public.class_invites%rowtype;
  new_member uuid;
  clean_nickname text := btrim(student_nickname);
begin
  if actor is null then
    raise exception '로그인해 주세요.' using errcode = '42501';
  end if;
  if clean_nickname is null or char_length(clean_nickname) not between 1 and 32 then
    raise exception '닉네임을 1~32자로 입력해 주세요.';
  end if;
  if invite_token is null or invite_token !~ '^[0-9a-f]{64}$' then
    raise exception '유효한 초대 링크를 사용해 주세요.';
  end if;

  select * into invite from public.class_invites
  where token_hash = extensions.digest(invite_token, 'sha256')
  for update;
  if not found or invite.redeemed_at is not null or invite.expires_at <= clock_timestamp() then
    raise exception '이미 사용했거나 만료된 초대 링크예요.';
  end if;

  insert into public.class_members(class_id, user_id, role, nickname)
  values (invite.class_id, actor, 'student', clean_nickname)
  on conflict (class_id, user_id) do nothing
  returning id into new_member;
  if new_member is null then
    raise exception '이미 이 학급의 구성원이에요.';
  end if;

  insert into public.accounts(class_id, member_id) values (invite.class_id, new_member);
  update public.class_invites set redeemed_at = clock_timestamp() where token_hash = invite.token_hash;
  insert into public.audit_events(class_id, actor_id, event_type, summary)
  values (invite.class_id, actor, 'student.joined', '학생이 초대 링크로 학급에 참여했습니다.');
  return invite.class_id;
end;
$$;

revoke all on function public.create_student_invite(uuid), public.join_class_by_invite(text, text) from public, anon;
grant execute on function public.create_student_invite(uuid), public.join_class_by_invite(text, text) to authenticated;
