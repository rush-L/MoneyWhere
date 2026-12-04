-- Budget rollover (spec section 12.1): a per-budget setting that carries a month's leftover into the next month's
-- budget for the same category. Only the setting is stored; carry-over is computed on the device from budgets and
-- transactions, never stored. Every budget that exists today starts off.
--
-- No policy changes: the existing owner-only insert/update policies already decide who may write the new column.
-- Members and former members can read it (select is member-scoped) but never write it.

alter table public.budgets add column rollover boolean not null default false;

-- Column grants (the table is revoked from anon/authenticated and re-granted per column, see 20261012000000_budgets.sql).
grant insert (rollover) on public.budgets to authenticated;
grant update (rollover) on public.budgets to authenticated;  -- wallet, category and month stay the identity
