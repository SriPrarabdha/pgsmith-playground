// Example queries for the SQL console. Each one runs against the database this page started: pgsmith 0.1.0, the
// Production and Staging environments exported from our demo Flagsmith, and 10,000 made-up users in app.users.
// The headless test in the playground's dev notes runs every one of them on PGlite before a deploy.
export const EXAMPLES = [
  {
    group: 'Evaluate',
    title: 'Every flag for one user',
    why: 'flags() evaluates the default environment (Production) and gives the reason the engine picked each answer.',
    sql: `-- Every flag Production serves user42, with Flagsmith's reason for each
select feature, enabled, value, reason
from flagsmith.flags('user42', '{"plan": "pro", "beta": true}');`,
  },
  {
    group: 'Evaluate',
    title: 'Is a feature on for this user?',
    why: 'is_enabled() returns a boolean, so it fits in a WHERE clause or a CASE.',
    sql: `-- Same user, two plans: the enterprise segment turns new_checkout on
select flagsmith.is_enabled('new_checkout', 'user-10', '{"plan": "enterprise"}') as as_enterprise,
       flagsmith.is_enabled('new_checkout', 'user-10', '{"plan": "free"}')       as as_free,
       flagsmith.value('new_checkout', 'user-10', '{"plan": "enterprise"}')      as enterprise_value;`,
  },
  {
    group: 'Evaluate',
    title: 'Which segments a user is in',
    why: 'get_segments() lists the segments that match, which explains the TARGETING_MATCH reasons in get_flags().',
    sql: `select * from flagsmith.get_segments('user-7', '{"country": "IN", "device": "ios", "plan": "team"}');

select feature, enabled, value, reason
from flagsmith.get_flags('user-7', '{"country": "IN", "device": "ios", "plan": "team"}');`,
  },
  {
    group: 'Evaluate',
    title: 'Production and Staging side by side',
    why: 'get_flags() takes an environment name, so one query can compare two environments for the same user.',
    sql: `select p.feature,
       p.enabled as production, p.value as production_value,
       s.enabled as staging,    s.value as staging_value
from flagsmith.get_flags('user42', '{"plan": "pro"}', 'production') p
full join flagsmith.get_flags('user42', '{"plan": "pro"}', 'staging') s using (feature)
order by 1;`,
  },
  {
    group: 'Bulk',
    title: 'Backfill every user\'s checkout version',
    why: 'One CREATE TABLE AS writes the flag state of all 10,000 users, hashed the same way the SDKs hash them.',
    sql: `drop table if exists app.checkout_assignment;

create table app.checkout_assignment as
select u.identifier,
       case when f.enabled then f.value #>> '{}' else 'v1' end as checkout,
       f.reason
from app.users u, lateral flagsmith.flag('new_checkout', u.identifier, u.traits) f;

select checkout, reason, count(*) as users
from app.checkout_assignment
group by 1, 2
order by users desc;`,
  },
  {
    group: 'Bulk',
    title: 'Count users per flag state',
    why: 'A LATERAL join over flags() gives every feature for every user, which a GROUP BY turns into a report.',
    sql: `select f.feature, f.enabled, f.value, count(*) as users
from app.users u, lateral flagsmith.flags(u.identifier, u.traits) f
group by 1, 2, 3
order by 1, users desc;`,
  },
  {
    group: 'Analytics',
    title: 'Plan mix per checkout version',
    why: 'The flag state is joined with columns from your own table, here the plan and lifetime value in app.users.',
    sql: `select case when f.enabled then f.value #>> '{}' else 'v1' end as checkout,
       u.traits ->> 'plan' as plan,
       count(*) as users,
       round(avg((u.traits ->> 'ltv')::numeric), 2) as avg_ltv
from app.users u, lateral flagsmith.flag('new_checkout', u.identifier, u.traits) f
group by 1, 2
order by 1, users desc;`,
  },
  {
    group: 'Analytics',
    title: 'The 25% rollout, by country',
    why: 'Segment membership is a function call, so it can be counted per country like any other column.',
    sql: `select u.traits ->> 'country' as country,
       count(*) as users,
       count(*) filter (where exists (
         select 1 from flagsmith.get_segments(u.identifier, u.traits) s where s.name = 'quarter_rollout'
       )) as in_quarter_rollout
from app.users u
group by 1
order by users desc;`,
  },
  {
    group: 'Security',
    title: 'Row-level security gated by a flag',
    why: 'A policy calls a flag, so each user sees only the offers for the checkout version Flagsmith serves them.',
    sql: `-- On Supabase the user comes from auth.uid(), which a client cannot set. PGlite has no auth schema, so this
-- example reads a session setting instead (app.identifier) and switches to a role without superuser rights,
-- which makes Postgres apply the policy.
drop schema if exists shop cascade;
create schema shop;
create table shop.offers (id int primary key, checkout text not null, title text not null);
insert into shop.offers values
  (1, 'v1',            'Classic checkout: free shipping over $50'),
  (2, 'v2',            'New checkout: one-click upsell'),
  (3, 'v2-enterprise', 'Enterprise checkout: pay by invoice');
alter table shop.offers enable row level security;

create function shop.my_checkout() returns text
language sql stable security definer set search_path = '' as $$
  select case when f.enabled then f.value #>> '{}' else 'v1' end
  from app.users u, flagsmith.flag('new_checkout', u.identifier, u.traits) f
  where u.identifier = current_setting('app.identifier', true)
$$;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'shopper') then create role shopper nologin; end if;
end $$;
grant usage on schema shop to shopper;
grant select on shop.offers to shopper;
grant execute on function shop.my_checkout() to shopper;
create policy offers_for_my_checkout on shop.offers for select to shopper
  using (checkout = (select shop.my_checkout()));

set app.identifier = 'user42';
set role shopper;
select current_setting('app.identifier') as signed_in_as, shop.my_checkout() as checkout, title from shop.offers;
reset role;

set app.identifier = 'user-12';
set role shopper;
select current_setting('app.identifier') as signed_in_as, shop.my_checkout() as checkout, title from shop.offers;
reset role;`,
  },
  {
    group: 'Under the hood',
    title: 'EXPLAIN a flag check over 10,000 users',
    why: 'flag() is a SQL function, so the planner inlines it into the scan instead of calling out per row.',
    sql: `explain analyze
select count(*)
from app.users u, lateral flagsmith.flag('dark_mode', u.identifier, u.traits) f
where f.enabled;`,
  },
  {
    group: 'Under the hood',
    title: 'The SQL pgsmith generated for Production',
    why: 'Each environment is compiled into a plain SQL function when it loads; this prints its source.',
    sql: `select pg_get_functiondef('flagsmith_c.flag_production'::regproc);`,
  },
  {
    group: 'Under the hood',
    title: 'The hash behind every percentage split',
    why: 'Splits hash the segment key with "<environment key>_<identifier>"; under 25 puts a user in quarter_rollout.',
    sql: `-- quarter_rollout has segment key 4 in Production; its split is 25%
select u.identifier,
       round(flagsmith.hash_pct('4', e.env_key || '_' || u.identifier)::numeric, 2) as pct,
       flagsmith.is_enabled('dark_mode', u.identifier, u.traits) as dark_mode
from app.users u, flagsmith.environments() e
where e.alias = 'production'
order by u.identifier
limit 12;`,
  },
  {
    group: 'Operations',
    title: 'Run the doctor',
    why: 'doctor() checks freshness, parity, pins and the Flagsmith settings that change how the SDKs evaluate.',
    sql: `select environment, topic, status, detail, fix
from flagsmith.doctor();`,
  },
  {
    group: 'Operations',
    title: 'Environments, health and load history',
    why: 'These are the views an operator reads first: what is loaded, how old it is, and what changed.',
    sql: `select alias, name, is_default, snapshot_id, compiled from flagsmith.environments();

select name, snapshot_id, source, age, pinned, compiled, status from flagsmith.health();

select at, snapshot_id, outcome, source from flagsmith.load_history('production', 5);`,
  },
  {
    group: 'Change a flag',
    title: 'Turn dark_mode on for everyone',
    why: 'apply_context() loads a new configuration the same way a sync does after you flip a flag in Flagsmith. This example rolls back at the end.',
    sql: `-- user-10 is outside the 25% rollout, so dark_mode is off for them
select feature, enabled, reason from flagsmith.flags('user-10') where feature = 'dark_mode';

-- Everything below runs in one transaction that is rolled back at the end, so the other pages keep the original
begin;
-- Switch dark_mode on in the live Production configuration and load it
select * from flagsmith.apply_context(
  (select jsonb_set(context::jsonb, '{features,dark_mode,enabled}', 'true')::json from flagsmith.live_context('production')),
  (select identity_overrides from flagsmith.live_context('production')),
  'sql console');
select feature, enabled, reason from flagsmith.flags('user-10') where feature = 'dark_mode';
rollback;

select feature, enabled, reason from flagsmith.flags('user-10') where feature = 'dark_mode';`,
  },
  {
    group: 'Change a flag',
    title: 'Roll back with pin, then unpin',
    why: 'pin() serves an earlier snapshot right away, which is how you undo a bad change while you fix it in Flagsmith.',
    sql: `begin;  -- rolled back at the end, so the other pages keep the original
-- A bad change arrives: dark_mode on for everyone
select * from flagsmith.apply_context(
  (select jsonb_set(context::jsonb, '{features,dark_mode,enabled}', 'true')::json from flagsmith.live_context('production')),
  (select identity_overrides from flagsmith.live_context('production')),
  'sql console');
select 'after the change' as at, enabled from flagsmith.flags('user-10') where feature = 'dark_mode';

-- Pin snapshot 1, the Production document this page loaded at start-up
select flagsmith.pin('production', 1);
select 'pinned to snapshot 1' as at, enabled from flagsmith.flags('user-10') where feature = 'dark_mode';

-- Unpin: back to the latest load
select flagsmith.unpin('production') as serving_snapshot;
select 'unpinned' as at, enabled from flagsmith.flags('user-10') where feature = 'dark_mode';
rollback;`,
  },
  {
    group: 'Change a flag',
    title: 'Preview a change with FlagShift',
    why: 'load_candidate() stores a configuration that is never served, and plan() counts which users it would move.',
    sql: `-- What if quarter_rollout went from 25% to 50%? Load that as a candidate (never served)...
select set_config('playground.candidate', flagsmith.load_candidate(
         regexp_replace(l.context::text, '"value"\\s*:\\s*"25"', '"value": "50"')::json,
         l.env_key, l.identity_overrides)::text, false) as candidate_snapshot
from flagsmith.live_context('production') l;

-- ...and count who it would move
select feature, users_changed, turned_on, turned_off, sample_identities[1:3] as examples
from flagsmith.plan('production', current_setting('playground.candidate')::bigint, 'app.users')
order by users_changed desc;`,
  },
];

export const DEFAULT_SQL = `-- Every flag Production serves user42. Edit anything and press Ctrl+Enter (⌘+Enter on a Mac).
select feature, enabled, value, reason
from flagsmith.flags('user42', '{"plan": "pro"}');`;

// The functions a user calls, from the SQL reference; clicking one puts this template in the editor.
export const FUNCTIONS = [
  ['flags', `select * from flagsmith.flags('user42', '{"plan": "pro"}');`],
  ['flag', `select * from flagsmith.flag('new_checkout', 'user42', '{"plan": "enterprise"}');`],
  ['is_enabled', `select flagsmith.is_enabled('dark_mode', 'user42', '{}');`],
  ['value', `select flagsmith.value('max_upload_mb', 'user42', '{"email": "a@corp.com", "app_version": "3.1.0"}');`],
  ['variant', `select flagsmith.variant('search_ranking', 'user42', '{}');`],
  ['get_flags', `select * from flagsmith.get_flags('user42', '{"plan": "pro"}', 'staging');`],
  ['get_segments', `select * from flagsmith.get_segments('user42', '{"plan": "pro"}');`],
  ['evaluate_context', `-- the engine's whole result for an EvaluationContext, as JSON
select jsonb_pretty(flagsmith.evaluate_context(
  (select context from flagsmith.live_context('production')), true)::jsonb);`],
  ['plan', `-- see the "Preview a change with FlagShift" example for a full plan
select * from flagsmith.environments();`],
  ['doctor', `select * from flagsmith.doctor();`],
  ['health', `select * from flagsmith.health();`],
  ['environments', `select * from flagsmith.environments();`],
  ['load_history', `select * from flagsmith.load_history('production', 10);`],
  ['live_context', `select jsonb_pretty(context::jsonb) from flagsmith.live_context('production');`],
];
