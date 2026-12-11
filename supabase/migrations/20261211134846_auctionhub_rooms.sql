create table public.auctionhub_rooms (
  code text primary key check (code ~ '^S[A-Z2-9]{6}$'),
  version integer not null check (version > 0),
  payload text not null
);

create table public.auctionhub_presence (
  room_code text not null references public.auctionhub_rooms(code) on delete cascade,
  member_id uuid not null,
  seen_at bigint not null,
  primary key (room_code, member_id)
);

alter table public.auctionhub_rooms enable row level security;
alter table public.auctionhub_presence enable row level security;

revoke all on public.auctionhub_rooms, public.auctionhub_presence from public, anon, authenticated, service_role;
grant select, insert, update on public.auctionhub_rooms, public.auctionhub_presence to service_role;

create function public.auctionhub_read_room(p_code text, p_known_version integer)
returns table(version integer, payload text)
language sql stable security invoker set search_path = ''
as $$
  select r.version, case when r.version = p_known_version then null else r.payload end
  from public.auctionhub_rooms r
  where r.code = p_code;
$$;

create function public.auctionhub_write_room(
  p_code text, p_expected_version integer, p_version integer, p_payload text
)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  if p_expected_version is null then
    insert into public.auctionhub_rooms (code, version, payload)
    values (p_code, p_version, p_payload)
    on conflict (code) do nothing;
  else
    update public.auctionhub_rooms
    set version = p_version, payload = p_payload
    where code = p_code and version = p_expected_version and p_version > p_expected_version;
  end if;
  return found;
end;
$$;

create function public.auctionhub_read_presence(p_code text)
returns table(member_id uuid, seen_at bigint)
language sql stable security invoker set search_path = ''
as $$
  select p.member_id, p.seen_at
  from public.auctionhub_presence p
  where p.room_code = p_code;
$$;

create function public.auctionhub_write_presence(p_code text, p_member uuid, p_seen_at bigint)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  insert into public.auctionhub_presence as p (room_code, member_id, seen_at)
  values (p_code, p_member, p_seen_at)
  on conflict (room_code, member_id) do update
  set seen_at = excluded.seen_at
  where p.seen_at < excluded.seen_at;
  return found;
end;
$$;

revoke execute on function public.auctionhub_read_room(text, integer),
  public.auctionhub_write_room(text, integer, integer, text),
  public.auctionhub_read_presence(text),
  public.auctionhub_write_presence(text, uuid, bigint)
  from public, anon, authenticated;
grant execute on function public.auctionhub_read_room(text, integer),
  public.auctionhub_write_room(text, integer, integer, text),
  public.auctionhub_read_presence(text),
  public.auctionhub_write_presence(text, uuid, bigint)
  to service_role;
