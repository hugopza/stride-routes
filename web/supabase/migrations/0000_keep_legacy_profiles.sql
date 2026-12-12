-- Keeps the legacy app's data: renames, deletes nothing. No-op on a fresh project.
-- Undo: drop the v2 public.profiles, then rename both back.
do $$
begin
  if to_regclass('public.profiles') is not null and to_regclass('public.legacy_profiles') is null then
    alter table public.profiles rename to legacy_profiles;
    -- The index name would collide with the v2 primary key.
    alter table public.legacy_profiles rename constraint profiles_pkey to legacy_profiles_pkey;
  end if;
end;
$$;
