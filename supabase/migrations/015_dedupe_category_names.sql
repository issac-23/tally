-- 014 only created categories_user_lower_name_key when no user had two
-- category names equal ignoring case, and skipped it with a notice otherwise.
-- This makes the index get created regardless, without deleting anything.
--
-- Where a user has clashing names, the oldest category (created_at, then id)
-- keeps its name and each later one gets ' (2)', ' (3)', ... appended. The
-- suffix is bumped until the name is free, and the name is trimmed so the
-- result stays within the 50 characters migration 008 allows.
-- Expenses point at categories by id, so none of them move.
--
-- Safe to run more than once: with no clashes it renames nothing.

do $$
declare
  r record;
  candidate text;
  n int;
begin
  for r in
    select id, user_id, name
    from (
      select id, user_id, name,
             row_number() over (
               partition by user_id, lower(name)
               order by created_at, id
             ) as rn
      from public.categories
      where user_id is not null
    ) ranked
    where rn > 1
    order by user_id, name, id
  loop
    n := 2;
    loop
      candidate := left(r.name, 50 - length(format(' (%s)', n))) || format(' (%s)', n);
      exit when not exists (
        select 1 from public.categories
        where user_id = r.user_id and lower(name) = lower(candidate)
      );
      n := n + 1;
    end loop;
    update public.categories set name = candidate where id = r.id;
  end loop;
end;
$$;

create unique index if not exists categories_user_lower_name_key
  on public.categories (user_id, lower(name));
