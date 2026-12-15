# Glossary

**Series**: every repeating expense row with the same recurrence, category and merchant (`seriesKey`). With no merchant, the description (trimmed, any case) stands in for it, so two unnamed expenses in one category stay two series; with neither, every unnamed row of that recurrence and category is one series. It is one commitment however many times it was logged. The amount is deliberately not part of it, so a price rise updates the series rather than starting a second one. A one-off (`once`) row is never in a series.

**Stands for the series**: the series' newest row, by date (`seriesHead`). Its amount is what the commitment costs, and it is the only row whose stop counts.

**Stop (`ends_on`)**: the first day a series no longer counts, set on the row that stands for it. An end date left on an older row does nothing. A one-off has nothing to end. When the row that stands for the series is deleted, redated or overtaken, the stop moves to the row that now does (`lib/entities/series.ts`). Logging the series again after its end day resumes it.

**Viewer day**: today's date in the viewer's own time zone, as `YYYY-MM-DD`. Derived in one place, `today(now, timeZone)` in lib/utils/calendar.ts. Stopping a series ends it on the viewer day, and whether a series is stopped is always asked of a given day (`stoppedOn`): a stopped charge doesn't count on its end day.
