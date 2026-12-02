# AGENTS.md

Label Vier CLI — pure-bash command tool (`labelvier`, shorthand `l4`; the old name `wp-takeoff` still works but is deprecated) for the Label Vier WordPress Starter Kit. No build step, no dependencies; bash sourced at runtime.

## Layout

- `labelvier` — entry point (real file). `l4` and `wp-takeoff` are symlinks to it — one source of truth, dispatched on by `$(basename "$0")`. Sources every `inc/*.sh`, then `main "$@"` runs `$1` as a function.
- `inc/*.sh` — one command collection per file. Filename == function name (`inc/release.sh` → `release()`).
- `inc/core.sh` — install/update/alias/generate machinery.
- `inc/helpers.sh` — shared `_`-prefixed helpers (`_echo_documentation`, `_echo_function_description`, `_dispatch`, `_flag_is_present`, `_is_semantic_version`, `_needs_active_wptakeoff_project`, `_require_brew`, `_confirm`, `_load_nvm`, `_require_nvm`, `_require_node`, `_require_npm`, `_prepare_node_cli`).
- `templates/example.sh.tpl` — scaffold template (`labelvier core generate`).
- `templates/` — files deployed to servers (cron runner, etc.) plus the scaffold template above.
- `node/<tool>/` — Node CLIs that bash can't reasonably do (e.g. `node/siteground`, browser login via Playwright; `node/uptime-kuma`, Socket.IO). Each has its own `package.json`/lockfile and `AGENTS.md`; the `inc/<tool>.sh` wrapper calls `_prepare_node_cli` (code present, node 20+, `npm ci` when the lockfile changed) and forwards all args. Code both tools need lives in `node/lib/` (`prompt.js`, `env.js`; no dependencies), imported as `../../lib/…`: don't copy it into a tool. Session commands follow siteground: `login`, `logout`, `session:status`; env overrides use the same keys as the tool's `.env` in the state dir. `node_modules` is gitignored; secrets go to `~/.config/labelvier/<tool>`, never into the checkout.
- `package.json` — only holds `version`.

## How commands work

- Each command is a **subshell function** `cmd() ( ... )` (parens, not braces).
- It contains an inner `main() { _dispatch "$filename" "$@"; }` — don't hand-roll the if/else, `_dispatch` (in `helpers.sh`) already does it: runs `$1` as a function with remaining args, prints that function's `# @description` (via `_echo_function_description`) instead of running it when the very next arg is `--help`, or falls back to `_echo_documentation` when no subcommand was given.
- `setup.sh` runs its `all` walkthrough when called without a subcommand (a bare `labelvier setup` is what new colleagues type); anything else still goes through `_dispatch`.
- `ssh.sh` and `ai.sh`'s nested `claude` subcommand are the two exceptions with hand-rolled dispatch (special forwarding / a hand-written second-level doc) — they inline the same `--help`-right-after-the-subcommand check rather than calling `_dispatch`. Mirror that inline check if you add another nested/special dispatcher. `siteground.sh` and `uptime-kuma.sh` forward everything to their Node CLI (`node/<tool>/src/cli.js`), which does its own help, `--help` and `✗ Unknown command`.
- Never pass an unguarded arg straight into `type -t`/`declare -f` when it might be `--help` or another flag — bash's `type`/`declare` parse a leading `--...` as their own option and error out instead of just failing the lookup. Guard with a `[[ "$name" == -* ]]` check (or `declare -f --`) before the lookup, as `_dispatch` and the top-level `labelvier` entry script do.
- The top-level help list is auto-generated from `declare -F` minus names starting with `_` or `main`. So **every internal helper must be `_`-prefixed** to stay hidden.
- Subcommand help comes from `# @function <name>` + `# @description <text>` comment pairs (single line each). Keep `@description` one terse sentence — name what it does, flags in short form (`--force`, not a parenthetical essay). Don't list requirements/usage examples/sub-details there; put those in the command's own `--help`-style output if it needs more, not in this comment.
- `<cmd> <sub> --help` prints that one `@description` line and does **not** run the subcommand — this is load-bearing, don't let a subcommand consume `--help` as a regular flag.
- A typo'd subcommand (non-empty, not flag-like, no matching function) prints `✗ Unknown command: <name>` before falling back to the docs, and returns/exits non-zero — distinct from the bare-call case (no error, docs only). `_dispatch`, the top-level `labelvier` entry script, and `ai.sh`'s nested `claude` all do this; mirror it in any other hand-rolled dispatcher.
- Color vars `$__red $__blue $__green $__bold $__reset` are set in `labelvier` and inherited — use them, don't redefine.

## Adding a command

1. Read `inc/hello.sh` (minimal) and `inc/cron.sh` / `inc/release.sh` (real) first; mirror their structure.
2. Scaffold with `labelvier core generate <command-name> <first-command-name>` — both args are optional and, if omitted, are asked for interactively; passing them makes it a non-interactive one-liner (the form an agent should use). Or copy the pattern from `templates/example.sh.tpl` by hand.
3. Underscore-prefix all helpers. Reuse `inc/helpers.sh` and `core _get_package_version`.
4. Use the `wt-command-builder` agent (`.claude/agents/`) for this work — it can run `core generate` itself instead of hand-writing the boilerplate.

## AI config templates

- `templates/claude/**` holds the files `labelvier ai claude install` deploys to `~/.claude` (WORDPRESS.md, GLOBAL.md, skills, ...). Each carries a `<!-- labelvier-ai-version: <n> -->` stamp.
- **Always bump that stamp when you change a template's content** — otherwise `labelvier ai claude check`/`install` sees no change and colleagues never receive the update.
- `templates/claude/skills/gtm/` is the optional GTM/GA4 skill (SKILL.md, requirements, `scripts/*.py`), installed by `_install_gtm_skill` in `inc/ai.sh` with a Python venv in the skill dir. The scripts are templates (`.py.tpl`) like everything else here: this repo is their source, and the stamp in `SKILL.md.tpl` must be bumped when any file of the skill changes. The service account key is not shipped: `_setup_gtm_key` asks for the whole JSON (pasted silently via `_ask_secret_input`, a path still works), validates it (type service_account + client_email + private_key), saves it with mode 600 in `~/.config/labelvier/lv-reporting.json` and only ever prints the client_email. Keep it out of output, logs and temp files.
- `labelvier ai mistral install` reuses the same `templates/claude/labelvier/*.md.tpl` for Mistral Vibe. Vibe has no `@import`, so GLOBAL/CLI/WORDPRESS/ANGULAR/BACKEND are inlined into a managed block in `${VIBE_HOME:-~/.vibe}/AGENTS.md`; that block's version is built from the template stamps, so the same stamp bump rolls it out. LARAVEL.md is copied to `~/.vibe/labelvier/` and the `~/.claude/labelvier/` path in BACKEND.md is rewritten to it. Keep templates tool-neutral (no Claude-only paths besides that one).
- `ai mistral install` also links the timesheet, dashboard, gtm and basecamp skills into `~/.vibe/skills` as symlinks to their Claude Code / `~/.agents` copy (one copy on disk; the `~/.claude/...` paths inside them stay valid), wires rtk via `rtk init -g --agent vibe` and installs caveman via `npx skills add JuliusBrussee/caveman --skill '*' -a mistral-vibe -g`. The toon hook stays Claude-only.

## Environment constraints

- macOS bash **3.2** + BSD userland: BSD `date` (`date -r <ts>`), BSD `sed -i ''`, `md5` (not `md5sum`). No `mapfile`/`readarray`.
- WordPress projects run in **Docker** — invoke WP-CLI via the project's `npm run wp` wrapper, not bare `wp` (`npm run wp -- --info` to pass assoc args).
- Read `.env` for ports/urls/paths (`DEV_THEME_PATH`, etc.).
- `core _run_update_checker` runs on every invocation; it `read`s for a git-pull confirmation — non-interactive callers (launchd/cron) get EOF and skip it.

## Verify changes safely

- `npm test` — the whole suite: `bash -n` on every file, bats (`tests/bats/<name>.bats`, one per `inc/<name>.sh`) and `node --test` (`node/siteground/test`). `tests/run.sh bats -- tests/bats/<name>.bats` runs one file. Rules and helpers: `tests/README.md`. A change to a command gets or updates tests in its `.bats` file.
- `bash -n inc/<file>.sh` — syntax.
- `./labelvier <cmd>` — prints docs (confirms dispatch + parsing).
- `./labelvier <cmd> <sub>` — runs subcommand.
- Never run destructive, remote (ssh/scp), or quota-spending subcommands just to "test". Confirm dispatch + syntax, or ask.

## Release

Bump `version` in `package.json` only when asked. The tool self-updates via `git pull` (`core update`); remote is GitHub (`labelvier/cli`).
