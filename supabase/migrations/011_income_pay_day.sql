-- A pay day for income sources.
--
-- Nothing said when a source pays out, so the upcoming list guessed: the day
-- it starts, or failing that the day it was added. A paycheck added on a
-- Tuesday that lands on Fridays showed up on the wrong day every week.
--
-- pay_on is any one day the source pays, past or future. Weekly and biweekly
-- pay days step from it; monthly and longer take its day of the month. It is
-- not starts_on, which says when the income begins and feeds the projection.

alter table public.income_sources
  add column pay_on date;

-- A pay day after the last one (ends_on) or before the income starts would
-- never be paid. Not valid: existing rows are all null, so there is nothing
-- to check, and it skips a full-table scan.
alter table public.income_sources
  add constraint income_sources_pay_on_in_range
  check (pay_on is null or ((ends_on is null or pay_on <= ends_on) and (starts_on is null or pay_on >= starts_on))) not valid;
