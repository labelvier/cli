# Superstart CLI

Runs a project locally from its `.starterkit.yml`. Run it through `labelvier superstart [command]`:
`inc/superstart.sh` checks node >= 20, runs `npm ci` when the lockfile changed, switches PATH to the
project's `.nvmrc` Node (via nvm, when installed) and forwards all arguments to `src/cli.js`. Point
`SUPERSTART_CLI_DIR` at another checkout to run that one instead. User docs and the manifest contract:
[../../docs/superstart.md](../../docs/superstart.md).

## Code

- [src/manifest.js](src/manifest.js): `SCHEMA` is the contract. Change it together with `docs/superstart.md`.
  `loadManifest` throws `ManifestError` with every problem at once.
- [src/runners.js](src/runners.js): what differs per stack (env templates, ports, db wait, start, URL).
- [src/steps.js](src/steps.js): the seven generic steps and `runSteps` (hooks after a step that did work).
  A step returns `{ status: 'done' | 'skipped', note }` or throws `StepError` (with `exitCode`).
- [src/data.js](src/data.js): the data step. WordPress through WP-CLI in the `wordpress` service, Laravel through
  artisan (Sail container as `sail`, else on the host). Only on an empty database, unless `ctx.options.fresh`.
  wp-cli-fixtures is built with host Composer into the cache dir (`FIXTURES_COMPOSER`, see the comment there
  for why not `wp package install`).
- [php/content.php](php/content.php): generated test content (data step); [php/lib.php](php/lib.php): helpers it shares
  with pages.php (Faker, placeholders, ACF values). All three are copied to `/tmp/superstart-php` in the container.
- [src/post.js](src/post.js) and [php/pages.php](php/pages.php): the post step. pages.php runs in the container
  with `wp eval-file`; check it with `php -l php/pages.php` (no PHP tests here, try it on a copy).
- [src/errors.js](src/errors.js): `StepError` and exit codes.
- [src/env.js](src/env.js): template comments and empty required keys. `.env` parsing is `../lib/env.js`.
- [src/init.js](src/init.js): stack detection and the starter manifest.
- [src/system.js](src/system.js): every process, port and sleep goes through this object.
- [src/cli.js](src/cli.js): commands. `main(argv, { cwd, sys, log })` is what the tests call.

## Rules

- Every step must be idempotent: check first, skip when done. A rerun after a failure picks up there.
- Never overwrite a value in `.env`. Only an empty generated key (Laravel `APP_KEY`) is filled in.
- Never empty a database without `fresh` or `db`, and those ask first (or `--yes`).
- No secrets handling: no fetching, storing or sharing of keys. Only check that required keys are filled.
- No project names, hosts or secret locations in this public repo, tests included.
- One dependency: `yaml`.

## Tests

`npm test` (node 21+ for the glob). Tests use a fake `system` from [test/helpers.js](test/helpers.js) that
records calls; nothing runs Docker, npm or composer for real. The wrapper has `tests/bats/superstart.bats`.
