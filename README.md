# pgsmith playground

**Live: https://sriprarabdha.github.io/pgsmith-playground/**

The page downloads PostgreSQL 19, compiled to WebAssembly ([PGlite](https://github.com/electric-sql/pglite)), and
installs the [pgsmith](https://github.com/SriPrarabdha/pgsmith) 0.1.0 release into it. pgsmith evaluates Flagsmith
feature flags inside Postgres. Every page talks to that one database:

| Page | What it does |
|---|---|
| [SQL](https://sriprarabdha.github.io/pgsmith-playground/#/sql) | A SQL console with examples: flags for a user, a backfill over 10,000 users, a row-level security policy that reads a flag, the query plan of a flag check, changing a flag. Errors come back from Postgres as they are. |
| [Tests](https://sriprarabdha.github.io/pgsmith-playground/#/tests) | Fetches the 230 cases of Flagsmith's [engine-test-data](https://github.com/Flagsmith/engine-test-data) v3.13.2 when you press Run and runs each on both of pgsmith's tiers, with a log line and an inspector for every case. **Break pgsmith** replaces one hashing function so you can watch the cases fail, and **Repair** puts it back. It can also download Flagsmith's own Python engine (`flagsmith-flag-engine` from PyPI, run with Pyodide) and compare it with pgsmith on inputs made up on the spot. |
| [Flags](https://sriprarabdha.github.io/pgsmith-playground/#/flags) | `flagsmith.get_flags()` and `get_segments()` for any identity and traits, with the engine's reason for each answer. |
| [Rollouts](https://sriprarabdha.github.io/pgsmith-playground/#/rollouts) | Move a percentage split and FlagShift (`flagsmith.plan`, `plan_diff`) counts and names the users who would change. |
| [Flagsmith](https://sriprarabdha.github.io/pgsmith-playground/#/flagsmith) | Loads an environment from Flagsmith's API straight from the browser (a public demo project, or your own server-side key and API URL), keeps it in sync, runs `flagsmith.doctor()`, and checks 50 users against the answers of Flagsmith's `/identities/` endpoint. It can also open an exported environment document. |

Your keys stay in the page's memory and are sent only to the API URL you type. The demo project's key in
`js/views/flagsmith.js` is a public, read-only server-side key for a throwaway Flagsmith project made for this page.

What's made up: the 10,000 users (`data/demo-users.sql`) and the Production and Staging environments in `data/`, which
were exported from the local Flagsmith of pgsmith's demo. The installer in `data/` is the published
`pgsmith--0.1.0.sql` from [release v0.1.0](https://github.com/SriPrarabdha/pgsmith/releases/tag/v0.1.0), run as a
script.

It is a static site: `python3 -m http.server` in this folder serves it. `js/db.js` boots the database, `js/app.js`
routes between pages, and each page is a module in `js/views/`. The design uses the taste-skill kit (`assets/`).

Licence: BSD-3-Clause. PGlite is Apache-2.0 and Pyodide is MPL-2.0, both loaded from jsDelivr. engine-test-data is
Flagsmith's and is fetched, not copied.
