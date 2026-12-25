-- Importing a long CSV without counting the user's expenses once per row.
--
-- 008's cap counts every expense the user has before each inserted row, and
-- 016 inserts a chunk one row at a time, so an import's cost grows with rows
-- times history: a 9,500-row file made the database count 45 million rows.
-- Here a chunk is one insert, and the cap is checked once per insert.
--
-- Apply by hand, after 016, as one script: between the drop and the create
-- there is no cap. The app needs no change and works before and after it. To
-- go back, run 016 again, then:
--   drop trigger transactions_row_cap on public.transactions;
--   create trigger transactions_row_cap before insert on public.transactions
--     for each row execute function public.enforce_row_cap(10000);

begin;

-- ----------------------------------------------------------------- row cap

-- The same rule as enforce_row_cap (008), after the statement instead of
-- before each row: the rows are in when it counts, so exactly `cap` is
-- allowed and one more rolls the whole statement back. It takes the same lock
-- before counting, so of two inserts racing for the last place the second
-- waits, then counts the first one's row.
create or replace function public.enforce_row_cap_once()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  cap   integer := tg_argv[0]::integer;
  owner uuid;
  total integer;
begin
  -- Ordered, so two statements covering the same users lock them in one order.
  for owner in
    select distinct user_id from inserted where user_id is not null order by user_id
  loop
    perform pg_advisory_xact_lock(hashtext(tg_table_name), hashtext(owner::text));

    execute format(
      'select count(*) from %I.%I where user_id = $1',
      tg_table_schema,
      tg_table_name
    )
    into total
    using owner;

    if total > cap then
      raise exception 'row limit reached: % allows % rows per user', tg_table_name, cap
        using errcode = 'check_violation';
    end if;
  end loop;

  return null;
end;
$$;

drop trigger if exists transactions_row_cap on public.transactions;
create trigger transactions_row_cap
  after insert on public.transactions
  referencing new table as inserted
  for each statement
  execute function public.enforce_row_cap_once(10000);

-- ------------------------------------------------------------------ import

-- 016's function with its loop turned into one insert. Everything 016 says
-- about the lock, the key, `target` and running as the caller still holds.
--
-- Every row is compared with what the user held before the chunk, not with the
-- chunk's own earlier rows. That gives the same answer because the app numbers
-- the targets of rows sharing a key one apart (lib/entities/transaction-import.ts):
-- once one of them is short of its target, so is each one after it.
create or replace function public.import_transactions_chunk(p_user_id uuid, p_rows jsonb)
returns table (added integer, skipped integer)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a json array';
  end if;

  -- Before the lock, so nobody can hold another user's (see 016).
  if p_user_id is distinct from auth.uid() then
    raise exception 'not your expenses' using errcode = '42501';
  end if;
  if jsonb_array_length(p_rows) > 500 then
    raise exception 'at most 500 rows per call';
  end if;

  perform pg_advisory_xact_lock(hashtext('transactions'), hashtext(p_user_id::text));

  -- A new statement, so it sees what another import committed before it
  -- released the lock.
  insert into public.transactions (user_id, amount, category_id, description, merchant, date, recurrence)
  select p_user_id, r.amount, r.category_id, r.description, r.merchant, r.date, coalesce(r.recurrence, 'once')
  from jsonb_to_recordset(p_rows) as r(
    date date, amount numeric, category_id uuid, description text,
    merchant text, recurrence text, target integer
  )
  where (
    select count(*)
    from public.transactions t
    where t.user_id = p_user_id
      and t.date = r.date
      and t.amount = r.amount
      and t.category_id is not distinct from r.category_id
      and coalesce(t.description, '') = coalesce(r.description, '')
      and lower(btrim(coalesce(t.merchant, ''), E' \t\n\r')) = lower(btrim(coalesce(r.merchant, ''), E' \t\n\r'))
      and t.recurrence = coalesce(r.recurrence, 'once')
  ) < r.target;

  get diagnostics added = row_count;
  skipped := jsonb_array_length(p_rows) - added;
  return next;
end;
$$;

revoke execute on function public.import_transactions_chunk(uuid, jsonb) from public, anon;
grant execute on function public.import_transactions_chunk(uuid, jsonb) to authenticated;

commit;
