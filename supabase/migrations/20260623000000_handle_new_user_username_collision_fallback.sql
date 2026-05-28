-- handle_new_user: on profiles.username collision, fall back to the
-- email local part. If that's unusable (Apple private relay or
-- missing) or also collides, suffix the candidate with the user-id
-- slug, which is guaranteed unique.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  meta_username text := nullif(new.raw_user_meta_data->>'username', '');
  meta_fullname text := nullif(new.raw_user_meta_data->>'full_name', '');
  email_local   text := nullif(split_part(coalesce(new.email, ''), '@', 1), '');
  email_domain  text := lower(split_part(coalesce(new.email, ''), '@', 2));
  email_usable  boolean := email_local is not null and email_domain <> 'privaterelay.appleid.com';
  id_slug       text := substr(replace(new.id::text, '-', ''), 1, 8);
  candidate     text;
begin
  -- Prefer an explicit username from the signup payload.
  candidate := meta_username;

  -- Then a first-name from Google's full_name.
  if candidate is null and meta_fullname is not null then
    candidate := split_part(meta_fullname, ' ', 1);
  end if;

  -- Then the email local part (skip Apple private relay).
  if candidate is null and email_usable then
    candidate := email_local;
  end if;

  -- Final fallback: deterministic, unique-per-user placeholder.
  if candidate is null then
    candidate := 'player_' || id_slug;
  end if;

  begin
    insert into public.profiles (id, username) values (new.id, candidate);
  exception when unique_violation then
    if email_usable and email_local <> candidate then
      begin
        insert into public.profiles (id, username) values (new.id, email_local);
      exception when unique_violation then
        insert into public.profiles (id, username)
          values (new.id, email_local || '_' || id_slug);
      end;
    else
      insert into public.profiles (id, username)
        values (new.id, candidate || '_' || id_slug);
    end if;
  end;

  return new;
end;
$function$;
