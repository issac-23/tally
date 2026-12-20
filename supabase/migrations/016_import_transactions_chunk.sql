-- Importing a CSV without doubling its rows when two imports run at once (#301).
--
-- The app plans an import by reading the user's expenses and inserting the
-- ones it doesn't find. Two identical rows are legitimate (two coffees the
-- same day), so a unique index can't stop the same file going in twice, and a
-- read followed by an insert can always be split by another request. This
-- function does the read and the insert as one step that holds the user's
-- lock: a second import waits, then counts the first one's rows and skips them.
--
-- Each row carries `target`, the number of expenses with its key the user
-- should hold once the row is in (what was stored when the import was planned,
-- plus the row's place among the file's new rows of that key). A row is
-- inserted only while the user holds fewer than that. So however two imports
-- interleave, the user ends with stored + file rows of each key, not twice.
--
-- The key is lib/utils/expense-key.ts: date, amount, category, description,
-- merchant (trimmed, lowercased) and recurrence. The merchant trim here is
-- space/tab/newline only; the app's trim also strips exotic Unicode spaces,
-- which can only let a race through for such a merchant, never drop a row.
--
-- SECURITY INVOKER, so RLS and the triggers still apply to every inserted row:
-- the row policy (auth.uid() = user_id), the category ownership check, the row
-- cap (008) and the CHECK constraints. A rejected row aborts the whole call,
-- so a chunk is all or nothing, as the plain insert it replaces was.

create or replace function public.import_transactions_chunk(p_user_id uuid, p_rows jsonb)
returns table (added integer, skipped integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r          jsonb;
  v_date     date;
  v_amount   numeric;
  v_category uuid;
  v_desc     text;
  v_merchant text;
  v_recur    text;
  v_target   integer;
  v_held     integer;
  n_added    integer := 0;
  n_skipped  integer := 0;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a json array';
  end if;

  -- The id is the caller's to send, so check it is theirs before taking its lock:
  -- otherwise anyone signed in could hold another user's lock (target 0 skips every
  -- row, so RLS would never be asked) and stall that user's inserts.
  if p_user_id is distinct from auth.uid() then
    raise exception 'not your expenses' using errcode = '42501';
  end if;
  if jsonb_array_length(p_rows) > 500 then
    raise exception 'at most 500 rows per call';
  end if;

  -- The same lock enforce_row_cap (008) takes for an insert, so an import also
  -- waits for, and is waited for by, any other write of this user's expenses.
  -- Held until the transaction ends, which is the end of this call.
  perform pg_advisory_xact_lock(hashtext('transactions'), hashtext(p_user_id::text));

  for r in select * from jsonb_array_elements(p_rows) loop
    v_date     := (r->>'date')::date;
    v_amount   := (r->>'amount')::numeric;
    v_category := (r->>'category_id')::uuid;
    v_desc     := r->>'description';
    v_merchant := r->>'merchant';
    v_recur    := coalesce(r->>'recurrence', 'once');
    v_target   := (r->>'target')::integer;

    -- A new statement in READ COMMITTED sees what the other import committed
    -- before it released the lock, and this call's own earlier inserts.
    select count(*) into v_held
    from public.transactions t
    where t.user_id = p_user_id
      and t.date = v_date
      and t.amount = v_amount
      and t.category_id is not distinct from v_category
      and coalesce(t.description, '') = coalesce(v_desc, '')
      and lower(btrim(coalesce(t.merchant, ''), E' \t\n\r')) = lower(btrim(coalesce(v_merchant, ''), E' \t\n\r'))
      and t.recurrence = v_recur;

    if v_held >= v_target then
      n_skipped := n_skipped + 1;
    else
      insert into public.transactions (user_id, amount, category_id, description, merchant, date, recurrence)
      values (p_user_id, v_amount, v_category, v_desc, v_merchant, v_date, v_recur);
      n_added := n_added + 1;
    end if;
  end loop;

  added := n_added;
  skipped := n_skipped;
  return next;
end;
$$;

revoke execute on function public.import_transactions_chunk(uuid, jsonb) from public, anon;
grant execute on function public.import_transactions_chunk(uuid, jsonb) to authenticated;
