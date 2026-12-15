-- Hardening from the migrations audit. All additive; apply by hand.
--
-- 1. Category colour and icon had no limits, so an owner could PATCH
--    megabyte strings across up to 100 categories.
-- 2. Deleting a category scanned every user's budgets, because the cascading
--    foreign key on budgets.category_id had no index starting with it.
-- 3. set_updated_at had no fixed search_path.
-- 4. The preset read policy applied to every role, so the anon key could read
--    the ten presets.
--
-- The two new CHECK constraints are NOT VALID, as in 008: every insert and
-- update is checked from here on, and rows already stored are not re-read, so
-- an old odd custom category can't stop this migration. 014 validates them
-- (only when no row breaks them). The presets already satisfy both. To see the
-- rows that would block validation first:
--   select id, user_id, name, color, icon from public.categories
--   where not (color ~ '^#[0-9A-Fa-f]{6}$') or char_length(icon) > 50;

-- ---------------------------------------------------------------- categories

-- Added only when missing, so running this file again after 014 has validated
-- them does not turn them back into not valid.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'categories_color_hex'
                 and conrelid = 'public.categories'::regclass) then
    alter table public.categories
      add constraint categories_color_hex
        check (color ~ '^#[0-9A-Fa-f]{6}$') not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'categories_icon_length'
                 and conrelid = 'public.categories'::regclass) then
    alter table public.categories
      add constraint categories_icon_length
        check (char_length(icon) <= 50) not valid;
  end if;
end $$;

-- Presets stay readable, but only once signed in. Same name and same rule as
-- 002, plus the role.
drop policy if exists "read presets and own categories" on public.categories;
create policy "read presets and own categories"
  on public.categories for select
  to authenticated
  using (is_preset = true or auth.uid() = user_id);

-- ------------------------------------------------------------------- budgets

-- The unique key (user_id, category_id) can't serve a lookup by category_id
-- alone, which is what the cascade on a category delete does.
create index if not exists budgets_category_idx
  on public.budgets (category_id);

-- ----------------------------------------------------------------- functions

-- The body only calls now(), which lives in pg_catalog and is always found.
alter function public.set_updated_at() set search_path = '';
