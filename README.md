# pgsmith playground

**Live: https://sriprarabdha.github.io/pgsmith-playground/**

Real PostgreSQL, compiled to WebAssembly ([PGlite](https://github.com/electric-sql/pglite)), running in your browser
tab with [pgsmith](https://github.com/SriPrarabdha/pgsmith) installed: Flagsmith feature flags evaluated inside
Postgres.

- **Flagsmith's own test suite, live.** The 230 cases of
  [engine-test-data](https://github.com/Flagsmith/engine-test-data) v3.13.2 are fetched from Flagsmith's repository
  when you press run and checked on both of pgsmith's tiers: 230/230 interpreter, 211/211 compiled (19 cases are
  served by the interpreter by design).
- **Flags for any user** with `flagsmith.get_flags()`, and Flagsmith's reason for each answer.
- **A FlagShift rollout plan**: move a percentage split and see, over 10,000 users, who it moves before it ships.
- **Your own Flagsmith**: open an environment document exported with
  `npx flagsmith-cli get ser.YOUR_KEY -e environment -o flagsmith.json`. This tab's Postgres reads it and runs
  `flagsmith.doctor()` on it; nothing is uploaded.

The installer is the published `pgsmith--0.1.0.sql` from
[release v0.1.0](https://github.com/SriPrarabdha/pgsmith/releases/tag/v0.1.0) (`data/`), run as a script. The demo
environments in `data/` are exported from the local Flagsmith of pgsmith's demo.

It is a static page: `python3 -m http.server` in this folder serves it. The page design uses the taste-skill kit
(`assets/`).

Licence: BSD-3-Clause. PGlite is Apache-2.0; engine-test-data is Flagsmith's and is fetched, not copied.
