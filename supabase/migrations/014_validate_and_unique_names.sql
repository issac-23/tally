-- Validate the NOT VALID constraints and make category names unique
-- regardless of case.
--
-- 008, 009, 011, 012 and 013 added CHECK constraints NOT VALID. They are
-- enforced on every insert and update, but a row that predates them can still
-- break them, and then any later update of that row (an edit, a stop, a
-- retag) fails, and a bulk retag fails the whole chunk. VALIDATE CONSTRAINT
-- re-reads the table and makes them full constraints.
--
-- This file is safe to run on live data. For each constraint it counts the
-- rows that break it and validates only when there are none; otherwise it
-- raises a NOTICE and leaves that constraint NOT VALID. Likewise the unique
-- index is created only when no user has two categories whose names match
-- ignoring case. Fix the rows the notices name, then run the file again
-- (it is idempotent). Run these first to see what would block, one row per
-- check; every count should be 0:
--
--   select 'transactions_amount_range', count(*) from public.transactions where not (amount > 0 and amount <= 9999999999.99)
--   union all select 'transactions_description_length', count(*) from public.transactions where char_length(description) > 200
--   union all select 'transactions_merchant_length', count(*) from public.transactions where char_length(merchant) > 100
--   union all select 'transactions_ends_on_check', count(*) from public.transactions where ends_on is not null and not (recurrence <> 'once' and ends_on >= date)
--   union all select 'income_sources_amount_max', count(*) from public.income_sources where amount > 9999999999.99
--   union all select 'income_sources_name_length', count(*) from public.income_sources where char_length(name) > 100
--   union all select 'income_sources_pay_on_in_range', count(*) from public.income_sources where pay_on is not null and not ((ends_on is null or pay_on <= ends_on) and (starts_on is null or pay_on >= starts_on))
--   union all select 'income_sources_dates_range', count(*) from public.income_sources where starts_on not between '1900-01-01' and '2100-12-31' or ends_on not between '1900-01-01' and '2100-12-31' or pay_on not between '1900-01-01' and '2100-12-31'
--   union all select 'categories_name_length', count(*) from public.categories where char_length(name) > 50
--   union all select 'categories_color_hex', count(*) from public.categories where not (color ~ '^#[0-9A-Fa-f]{6}$')
--   union all select 'categories_icon_length', count(*) from public.categories where char_length(icon) > 50
--   union all select 'profiles_savings_balance_range', count(*) from public.profiles where not (savings_balance >= 0 and savings_balance <= 9999999999.99)
--   union all select 'categories_user_lower_name_key (duplicate groups)', count(*) from (select 1 from public.categories where user_id is not null group by user_id, lower(name) having count(*) > 1) d;
--
-- Names that collide, to rename or delete (deleting a category moves its
-- expenses to Uncategorized and deletes its budget):
--   select user_id, lower(name), array_agg(id), array_agg(name) from public.categories
--   where user_id is not null group by user_id, lower(name) having count(*) > 1;

do $$
declare
  c record;
  bad bigint;
begin
  -- Each unvalidated constraint, with a query counting rows that break it.
  for c in
    select * from (values
      ('transactions',  'transactions_amount_range',
        'select count(*) from public.transactions where not (amount > 0 and amount <= 9999999999.99)'),
      ('transactions',  'transactions_description_length',
        'select count(*) from public.transactions where char_length(description) > 200'),
      ('transactions',  'transactions_merchant_length',
        'select count(*) from public.transactions where char_length(merchant) > 100'),
      ('transactions',  'transactions_ends_on_check',
        'select count(*) from public.transactions where ends_on is not null and not (recurrence <> ''once'' and ends_on >= date)'),
      ('income_sources', 'income_sources_amount_max',
        'select count(*) from public.income_sources where amount > 9999999999.99'),
      ('income_sources', 'income_sources_name_length',
        'select count(*) from public.income_sources where char_length(name) > 100'),
      ('income_sources', 'income_sources_pay_on_in_range',
        'select count(*) from public.income_sources where pay_on is not null and not ((ends_on is null or pay_on <= ends_on) and (starts_on is null or pay_on >= starts_on))'),
      ('income_sources', 'income_sources_dates_range',
        'select count(*) from public.income_sources where starts_on not between ''1900-01-01'' and ''2100-12-31'' or ends_on not between ''1900-01-01'' and ''2100-12-31'' or pay_on not between ''1900-01-01'' and ''2100-12-31'''),
      ('categories',    'categories_name_length',
        'select count(*) from public.categories where char_length(name) > 50'),
      ('categories',    'categories_color_hex',
        'select count(*) from public.categories where not (color ~ ''^#[0-9A-Fa-f]{6}$'')'),
      ('categories',    'categories_icon_length',
        'select count(*) from public.categories where char_length(icon) > 50'),
      ('profiles',      'profiles_savings_balance_range',
        'select count(*) from public.profiles where not (savings_balance >= 0 and savings_balance <= 9999999999.99)')
    ) as t(tbl, name, count_sql)
  loop
    -- Skip a constraint that is already validated or doesn't exist.
    if not exists (
      select 1 from pg_constraint
      where conname = c.name
        and conrelid = format('public.%I', c.tbl)::regclass
        and not convalidated
    ) then
      continue;
    end if;

    execute c.count_sql into bad;
    if bad = 0 then
      execute format('alter table public.%I validate constraint %I', c.tbl, c.name);
    else
      raise notice 'not validated: % has % violating row(s)', c.name, bad;
    end if;
  end loop;

  -- 002's unique (user_id, name) is case sensitive, so "Food" and "food" both
  -- insert. Presets (user_id null) are never equal to each other here, and
  -- createCategory already refuses a custom name that matches a preset.
  if exists (
    select 1 from public.categories
    where user_id is not null
    group by user_id, lower(name)
    having count(*) > 1
  ) then
    raise notice 'not created: categories_user_lower_name_key, some user has two categories whose names match ignoring case';
  else
    create unique index if not exists categories_user_lower_name_key
      on public.categories (user_id, lower(name));
  end if;
end;
$$;
