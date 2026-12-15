-- Bounds on income dates.
--
-- starts_on, ends_on and pay_on were only real dates, so a pay day of
-- 9999-12-31 was storable and made every dashboard load step a weekly source
-- back ~400,000 times. The app now refuses dates before 1900 and more than
-- about ten years ahead (lib/utils/income.ts). The database can't count from
-- today in a CHECK, so it holds a fixed outer limit instead.
--
-- Not valid, as in 008: every insert and update is checked from here on, and
-- rows already stored aren't re-read.
alter table public.income_sources
  add constraint income_sources_dates_range
  check (
    (starts_on is null or (starts_on >= '1900-01-01' and starts_on <= '2100-12-31'))
    and (ends_on is null or (ends_on >= '1900-01-01' and ends_on <= '2100-12-31'))
    and (pay_on is null or (pay_on >= '1900-01-01' and pay_on <= '2100-12-31'))
  ) not valid;
