-- Users created before the v2 signup trigger get their v2 rows.
-- No-op on a fresh project (no users yet, no legacy table).
do $$
begin
  if to_regclass('public.legacy_profiles') is not null then
    insert into public.profiles (user_id, display_name)
    select u.id, left(l.display_name, 80)
    from auth.users u left join public.legacy_profiles l on l.id = u.id
    on conflict do nothing;
  end if;
  insert into public.profiles (user_id) select id from auth.users on conflict do nothing;
  insert into public.preferences (user_id) select id from auth.users on conflict do nothing;
end;
$$;
