# A series is identified by cadence, category and merchant, not by amount

Repeating expenses are grouped into a series by recurrence, category and merchant. The amount is left out on purpose, so a price rise (rent going up) updates the existing series instead of starting a second one that would double-count.

**Considered options**
- Include the amount in the identity: rejected, because every price change would create a new series that keeps counting until someone stops the old one.
- Give each series an explicit id: rejected for now. It would need a table and a migration, and the derived key already works for stop, resume and backfill.

**Consequences**
- Two genuinely separate charges with the same cadence, category and merchant (two Netflix accounts) merge into one commitment, at the newest amount.
- Rows with no merchant collapse into one series per category and cadence.
- Editing the cadence, category or merchant of the newest row has to carry the older rows along, or the old series keeps counting.
