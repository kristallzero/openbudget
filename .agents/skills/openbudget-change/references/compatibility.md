# Client compatibility

Compare the changed OpenAPI operation with the typed web caller and any other
client present in the checkout. Identify clients and flows actually checked.
For a client that does not exist or is unavailable, record the contract
assumption and a concrete follow-up.

When relevant, compare omission versus null, defaults, errors and status codes,
money precision, occurrence versus creation dates, and auth refresh/retry.
Treat `next_cursor` as opaque. Preserve the filter and sort context across
pages and verify how a client identifies the final page. Record any deliberate
behavior change and the corresponding client or data migration plan.
