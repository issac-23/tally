-- A monthly budget per category.
--
-- The dashboard says where the money went but not whether that was more than
-- the user meant to spend. A budget is a cap on one category's spending for a
-- calendar month; the dashboard warns as spending gets close to it.
--
-- One budget per category per user, so setting it again changes the amount
-- rather than adding a second row. Deleting the category deletes its budget.

create table public.budgets (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  -- Same bound as every other amount (008): what numeric(12, 2) can hold.
  amount      numeric(12, 2) not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  constraint budgets_amount_range
    check (amount > 0 and amount <= 9999999999.99),
  constraint budgets_user_category_key unique (user_id, category_id)
);

-- The unique key's index starts with user_id, so it also serves the
-- per-user reads and the row-cap count; no separate index is needed.

create trigger budgets_set_updated_at
  before update on public.budgets
  for each row
  execute function public.set_updated_at();

alter table public.budgets enable row level security;

create policy "users can read own budgets"
  on public.budgets for select
  using (auth.uid() = user_id);

create policy "users can insert own budgets"
  on public.budgets for insert
  with check (auth.uid() = user_id);

create policy "users can update own budgets"
  on public.budgets for update
  using (auth.uid() = user_id);

create policy "users can delete own budgets"
  on public.budgets for delete
  using (auth.uid() = user_id);

-- The same two guards 008 put on transactions, with its functions.
--
-- category_id is a plain foreign key, and foreign key checks don't go
-- through RLS, so without this a direct PostgREST call could put a budget on
-- another user's category.
create trigger budgets_category_ownership
  before insert or update on public.budgets
  for each row
  execute function public.enforce_category_ownership();

-- The app sets a budget with an upsert, and Postgres fires before-insert
-- triggers on an upsert even when it ends up updating the existing row. The
-- unique key already holds a user to one budget per category they can use
-- (10 presets plus at most 100 of their own), so the cap is set well above
-- that and only stops something that got around both.
create trigger budgets_row_cap
  before insert on public.budgets
  for each row
  execute function public.enforce_row_cap(200);
