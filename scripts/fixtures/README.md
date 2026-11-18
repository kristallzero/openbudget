# Financial acceptance fixtures

`currency-conversions.json` contains exact conversion cases for zero-, two-
and three-decimal currencies, 18-digit rates, half-even ties, and aggregation
of already-rounded operation equivalents.

`import-120.csv` contains 120 data rows. For the duplicate acceptance scenario,
seed the importing account with these two expense transactions in `Food`:

- `fixture` / `fixture-account` / `known-1`: 10.00 USD, 2026-11-15,
  description `Known duplicate`, with this reliable source identity.
- 12.34 USD, 2026-11-15, description `Candidate`, without a source identity.

Map the fixture's source/account/ID columns explicitly. There are 117 otherwise
valid rows (including the known ID and business-field candidate) and three
invalid rows. Explicit partial import with candidate Skip adds 115, skips two
duplicates and rejects three invalid rows (five not added). Add as new adds
116, skips one known ID and rejects three invalid rows (four not added).
Each scenario needs a fresh account
so running one does not change the duplicate classification of the next.

The file does not authorize creating missing categories. Category mapping and
optional creation must be confirmed by the import flow before committing rows.
