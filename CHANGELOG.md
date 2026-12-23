# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- `cron interval <domain> [--every 5|15] [--yes] [--force]` changes how often the cron runner of a SiteGround site runs, without SSH. With `--force` it adds the runner job at the new interval from a random start minute and then removes the old runner job, so the site never goes without a cron. Other cron jobs stay. Without a terminal it needs `--yes`.
- `labelvier tools compile` runs the Rust starter kit engine (`l4` 2.0.0-beta.1), bundled for macOS and Linux in `bin/` (`l4-darwin-arm64`, `l4-darwin-x64`, `l4-linux-x64`, `l4-linux-arm64`; the Linux binaries are static and also run in WSL2). It works from the project root and the theme folder, reads the project `.env` and passes the arguments on (`build --prod`). `L4_BIN` runs your own build. Without a binary for this machine it falls back to the theme's old engine (1.x); a failed build does not.
- `siteground mail:login <domain|email>` opens the webmail of a mailbox in the browser without its password, like "Log in to Webmail" in Site Tools. With a domain it asks which mailbox when the site has several; `--email <address>` picks one (also for a mailbox on a parked domain) and `--print` prints the link instead of opening it.
- `ai claude install` offers the optional GTM/GA4 skill (`gtm`): read-only scripts for Google Tag Manager containers and GA4 page views, via the `lv-reporting` service account. It is asked first (skipped without a terminal), installed in `~/.claude/skills/gtm` with its own Python venv (a missing `python3` or a failed `pip` only gives a hint), refreshed when outdated and overwritten only with `--force`. The service account key is not shipped: keep it in a password manager (e.g. Apple Passwords) and paste the whole JSON when the install asks for it (nothing is shown while pasting; a path still works). It is checked (service account with client_email and private_key) and saved with mode 600 in `~/.config/labelvier/lv-reporting.json` (or point `GTM_SERVICE_ACCOUNT_FILE` at it); an invalid paste, empty answer or missing terminal only gives a hint. `ai check` reports the skill, `ai claude uninstall` removes it (not the key) and `ai mistral install` links it as an optional skill.

### Changed
- `cron deploy` still skips a site that already runs the runner; `--force` replaces a runner job at another interval. `--yes` skips the question.
- The `CLI.md` instructions for AI agents (version 10) describe this. Run `labelvier ai update` to get them.

## [1.10.0] - 2026-11-27

### Added
- `cron deploy` asks, after uploading the runner, to add the `*/5 * * * * /bin/bash /home/customer/run_cron_jobs.sh` cron job through `labelvier siteground site:cron`. It skips the job when the site already has it. Without a terminal, when you answer no or when SiteGround fails, it prints the line to add by hand, as before.

### Changed
- The `CLI.md` instructions for AI agents (version 6) describe this. Run `labelvier ai update` to get them.

## [1.9.3] - 2026-11-24

### Fixed
- `gitops setup` writes `shared/public/.htaccess` when it is missing or empty: SiteGround's `AddHandler` line (taken from the old `public_html/.htaccess`, or built from the site's PHP version) above the project's `public/.htaccess` or the Laravel default. Before, Deployer created an empty file and every URL but `/` gave a 404. A file with content is never overwritten.
- The generated `deploy.php` seeds an empty `shared/public/.htaccess` from the release (`deploy:htaccess`) and creates `storage/framework/*`, `storage/logs`, `storage/app/public` and `bootstrap/cache` on an empty server before composer runs (`deploy:storage_dirs`).
- The generated staging workflow merges into the latest `origin/staging` and retries once when the push is rejected, so a push to `staging` during a deploy no longer fails the run.

### Changed
- The generated staging workflow also runs on a push to `staging`, so `labelvier deploy staging` deploys through GitHub Actions. The push the workflow makes itself starts no new run.
- `deploy staging` in a project whose `deploy-staging.yml` runs on `staging` only pushes: it does not need a `deploy-staging` npm script and leaves the deploy (and cache) to GitHub Actions. Existing GitOps projects keep their old workflow and `deploy.php`: update those by hand.
- The `CLI.md` instructions for AI agents (version 5) describe this. Run `labelvier ai update` to get them.

## [1.9.2] - 2026-11-23

### Added
- `labelvier gitops deployer` writes the SiteGround `deploy.php` for a Laravel project (Deployer `recipe/laravel.php`) and offers `composer require --dev deployer/deployer`. It never overwrites an existing `deploy.php`. The app `.env` stays on the server, never in GitHub.

### Changed
- `gitops status` suggests `gitops deployer` when `deploy.php` is missing, and `gitops status` and `gitops setup` warn when an existing `deploy.php` does not require `recipe/laravel.php`.
- The `CLI.md` (version 4) and `LARAVEL.md` (version 2) instructions for AI agents mention `gitops deployer`. Run `labelvier ai update` to get them.

## [1.9.1] - 2026-11-18

### Changed
- The `CLI.md` instructions for AI agents (version 3) describe `gitops`, `siteground site:backup`, `site:db-password`, `site:alias`, `site:ssl --alias/--aliases` and `zed`, and add the new write commands to the ask-first list. Run `labelvier ai update` to get them.

## [1.9.0] - 2026-11-18

### Added
- `siteground site:backup <domain>` lists the Site Tools backups (system and manual); `--create [--name "<label>"]` makes an on-demand backup and waits until it is done (up to 30 minutes; if it is still running after that, the command says so and you should not run `--create` again). Times and the default label use local time. Endpoints are derived from the Site Tools bundle and tested against the fake API; not yet verified live. When SiteGround reports the backup task as failed, the command says no backup was made and to try again, instead of only repeating the raw task error.
- `siteground site:db-password <domain> [--user <name>]` gives an existing database user a new generated password. The password is saved in the site credentials file before SiteGround is asked, so a failed change never loses it. The command asks first; without a terminal it needs `--yes`.
- `siteground site:alias <domain>` lists the parked domains of a site; `--add <alias> [--ssl] [--no-https]` parks a new one. `site:ssl --alias <alias>` secures one parked domain, and `site:ssl <domain>` offers to secure parked domains without a certificate (`--aliases` / `--no-aliases`, default no).
- `labelvier gitops setup`: wizard that sets up GitOps for a Laravel project on SiteGround. It creates a deploy key, prepares the server (shared `.env`/storage, `public_html` symlink), sets the GitHub environment secrets, scaffolds `deploy.php` and the workflow, and runs the first deploy. Also `gitops status` and `gitops tests`, which checks for local tests and offers to run them in GitHub Actions before each staging deploy (a failing test blocks it) and on every PR that is opened or updated. CI uses the PHP version SiteGround runs for the site.

### Changed
- `siteground site:backup` errors are one readable line with the domain, the cause (HTTP status and SiteGround's message, or the network error) and a next step. A 401/403 points to `labelvier siteground login`. When the backup was started but its status could not be fetched (HTTP error, expired session or network error), the command says the backup may still be running and not to run `--create` again. A create call that gets no answer says the backup may have started anyway and to check `site:backup` before retrying.
- The CLI never prints an empty `Error: ` line; an error without a message falls back on its name or status.
- When `npm ci` fails while installing the SiteGround or Uptime Kuma dependencies, the wrapper shows the last lines of npm's output and a hint instead of hiding it.
- CI runs on actions/checkout v7, actions/setup-node v7 and bats-core/bats-action 4.1.0.

### Fixed
- `l4 release finish` respects the project's tag prefix: a project that tags `v1.2.3` no longer gets a bare `1.2.3` tag. The prefix comes from `gitflow.prefix.versiontag` when set (an empty value means no prefix), otherwise from the most recently created version tag. A prefix already in the branch name (`release/v1.2.3`) is kept as is.

## [1.8.0] - 2026-11-18

### Added
- `labelvier uptime-kuma`: manage the monitors on status.labelvier.nl from the terminal. It replaces the `uptime-kuma` script in the uptime-kuma Docker project, which needed a Python venv and only supported Uptime Kuma 1.x (the server runs 2.3.2).
  - `list`, `add <url>`, `pause`, `resume`, `delete` and `update`, plus `set-interval`, `set-timeout` and `set-method`.
  - Pick monitors with `--domain` (includes subdomains and www), `--id`, `--filter`, `--name`, `--tag` or `--all`.
  - Writes first list the monitors they will change and ask for confirmation; `--yes` skips the question.
  - `add` uses our usual settings (every 5 minutes, HEAD, 3 retries, default notifications) and asks first when the domain already has a monitor.
- `labelvier uptime-kuma login` reads the shared login from `~/Sites/uptime-kuma/.env` and stores only a token in `~/.config/labelvier/uptime-kuma` (chmod 600), never the password. Without a working token every command explains where the login is and offers to log in right away.
- The `CLI.md` instructions for AI agents describe `uptime-kuma` (version 2). Run `labelvier ai update` to get them.

### Changed
- siteground and uptime-kuma share their terminal prompts, `.env` handling and wrapper checks (`node/lib`, `_prepare_node_cli`). siteground works as before.

### Fixed
- The siteground demo mode sometimes made a 9-character database name, which made a test fail at random.

## [1.7.0] - 2026-11-18

### Added
- `CLI.md` instruction file for AI agents: what the `labelvier` commands do, the SiteGround workflows (SSH keys, cron, site setup) and which commands need confirmation first. `labelvier ai claude install` adds it to the CLAUDE.md snippet (version 3), `labelvier ai mistral install` inlines it in the Vibe block. Run `labelvier ai update` to get it.

## [1.6.2] - 2026-11-16

### Changed
- `labelvier setup tools` asks right away whether to clean up wp-takeoff leftovers ([Y/n]), like it does for a missing tool. Without a terminal it only checks. The separate wp-takeoff section in `labelvier setup` is gone; the tools step covers it.

## [1.6.1] - 2026-11-16

### Fixed
- Clicking the auto-update notification now leads to the wp-takeoff cleanup. `labelvier setup tools` fails when wp-takeoff leftovers exist, so the notification opens `labelvier setup`, and setup now starts with the cleanup. This also works for installs that update from 1.5.0 or 1.6.0.

### Changed
- After a manual update the wp-takeoff cleanup runs right away, before the question to run `labelvier setup`. Setup then skips the cleanup.

## [1.6.0] - 2026-11-16

### Added
- `labelvier core cleanup`: finds leftovers of the old wp-takeoff CLI. Aliases that still call `wp-takeoff` (such as `wt`) in `.bashrc`, `.zshrc`, `.bash_profile` or `.zprofile` can be removed or changed to `labelvier`. The old `~/.wp-takeoff` checkout (also when it is a symlink) can be removed, together with the PATH line that added it. A checkout with uncommitted changes is never removed automatically.
- The wp-takeoff check runs with the 12-hour update check and in `labelvier setup`.

## [1.5.0] - 2026-11-12

### Added
- `labelvier ai mistral install|uninstall`: rolls the Label Vier GLOBAL/WORDPRESS/ANGULAR/BACKEND instructions out to Mistral Vibe as a managed block in `~/.vibe/AGENTS.md` (respects `VIBE_HOME`), with LARAVEL.md loaded on demand.
- `labelvier ai mistral install` also links the timesheet, dashboard and basecamp skills into `~/.vibe/skills`, wires rtk into Vibe and installs the caveman skills for Vibe (`--skip-caveman` to leave it out).
- Caveman is always on in Vibe: `ai mistral install` writes the full caveman ruleset (from the installed `SKILL.md`) into `~/.vibe/AGENTS.md` as a `<!-- caveman-begin/end -->` block, because Vibe does not auto-activate skills.
- `labelvier ai check` reports the Mistral Vibe config when Vibe is installed.
- `labelvier siteground sites` and `labelvier siteground accounts` show the hosting server IP next to each site/account.

## [1.4.1] - 2026-11-11

### Changed

- `WORDPRESS.md` (AI config, stamp 3) gets a Testing section: functional Playwright tests for interactive and critical changes, smoke and axe checks on touched templates, PHPUnit for business logic, no default screenshot tests. Subagents with a narrower scope list the tests they need instead of writing them.

## [1.4.0] - 2026-11-05

### Added

- `l4 --version` (and `-v`) prints the installed version.
- `l4 changelog` opens the changelog in a pager, like `man`, with colour and bold markdown.

## [1.3.1] - 2026-11-05

### Changed

- WORDPRESS.md template: prefer Action Scheduler over WP-Cron for cron jobs (template version 2).

### Documentation

- AGENTS.md: bump the `labelvier-ai-version` stamp whenever an AI config template changes.

## [1.3.0] - 2026-11-04

### Added
- `siteground site:login <domain|url>` opens the WordPress admin panel in the browser with a one-time login link (`--print` prints the link instead). SiteGround always logs in as the first administrator and has no option to choose; `site:login` therefore patches the login script on the site through the File Manager API, so the first administrator with an `@labelvier.nl` address is used when there is one. `--admin-domain <domain>` changes the domain, `--admin-domain any` keeps SiteGround's choice. When the script cannot be read or changed, it warns and uses the unchanged link.
- `siteground site:info` shows the storage a site uses, with its share of the plan limit.
- `LARAVEL.md` global Claude config: the default Label Vier Laravel stack (latest Laravel, Livewire + Flux UI free, MariaDB, Sail, Pest, Playwright, Deployer) and its conventions, distilled from the existing Laravel projects. New projects and dependencies always start on the latest stable versions. Deploys go through GitOps, set up with `labelvier gitops setup`.
- `BACKEND.md`: a short router that is always loaded and tells Claude to read `LARAVEL.md` only for Laravel work, so other sessions don't spend tokens on it. `ai claude install` installs both and wires `BACKEND.md` into `~/.claude/CLAUDE.md`. The managed snippet moves to version 2, so `ai check` flags existing installs as outdated until the next install.

### Changed
- `core update` shows a friendlier, clickable update notification.
- CI runs on Node 24 and only on pull requests and pushes to `develop` and `master`. Playwright is updated to 1.64.1.

### Fixed
- A SiteGround session that is expired or rejected (for example `sessionexpired` on the token refresh), or missing, starts the browser login in a terminal and carries on, instead of failing with an error. Piped runs and sessions from `SG_REFRESH_TOKEN` still fail with a hint. Chromium for the login is installed on demand.
- `siteground site:php` switches sites on standard PHP to Ultrafast PHP before setting the version.

## [1.2.1] - 2026-10-23

### Fixed
- `core generate` and `release start` used BSD-only `sed -i ''` and failed on Linux. The test suite now passes on Ubuntu and macOS in CI.

## [1.2.0] - 2026-10-20

### Added
- `siteground setup` stores your email and password, and optionally the TOTP secret (base32 from the authenticator setup), in `~/.config/labelvier/siteground/.env` (chmod 600). Store the TOTP secret on as few machines as possible: with it the file alone logs in.
- `siteground login` logs in by itself after `setup`: it fills the form and the 2FA code, waits for the login app to load before submitting, and ticks "Stay logged in" so the session lasts 30 days instead of 24 hours. Without `setup` it opens the browser for you as before. A reCAPTCHA or a missing value is left to you in the browser window.
- `siteground logout` removes the session and browser profile; `logout --forget` also the stored credentials.
- `ai claude install` offers the Label Vier Dashboard API skill (plugins, WordPress versions, PageSpeed scores and contacts per website). It asks for `LV_DASHBOARD_API_KEY` (stored in `~/.claude/.env`), is optional and, once installed, kept up to date without asking. `ai check` reports the key only when the skill is installed.
- Test suite: `npm test` runs `bash -n` on every file, 516 bats tests (`tests/bats`, one file per command collection, sandboxed with stubbed ssh/rsync/npm/brew/docker/claude) and 142 node tests (`node/siteground/test`). Runs in parallel with GNU parallel (`brew install parallel`), and on GitHub Actions for Ubuntu and macOS. Rules in `tests/README.md`.

### Fixed
- Bare `labelvier <command>` and `<command> <sub> --help` exited 1; they now exit 0 (a typo'd subcommand still exits 1).
- Colour codes are off when `NO_COLOR` is set or output is not a terminal; `_`-prefixed helpers are no longer callable as commands.
- `core update` exited 1 when already up-to-date. The Bitbucket remote migration pointed at the old `WP-Takeoff-CLI` repository instead of `labelvier/cli`.
- `migrate staging` built every remote command from the wrong variable, so no remote step worked. `migrate run` created `migration_profiles` in the current directory instead of the CLI directory, so the first profile save failed. The multisite `.htaccess` rewrite used BSD-only `sed -i`; it is now portable. `migrate sync-status` stops with a message instead of running `ssh` with an empty host when there is no migration or profile.
- `starterkit update`: the `DEV_THEME_PATH` check could never trigger.
- `storage` used an undefined colour variable.
- `convert-to-webp` template: without GNU parallel, GIFs were converted with `cwebp` and lost their animation; on macOS, files that already were WebP were converted again.
- `siteground session:status` crashed on a session file without a valid JWT; `session:import` now rejects invalid tokens with a clear message.
- `ai update` now asks for missing API tokens and the optional tools instead of silently skipping them: the fix runs with the terminal on stdin, and the action list travels over a separate descriptor.
- The `claude` CLI is run with stdin from `/dev/null`. With the terminal on stdin it left the tty in non-canonical mode, after which `[Y/n]` prompts were skipped and pasted tokens were lost.

## [1.1.2] - 2026-10-20

### Fixed
- After updating itself (`core update` or the update question every 12 hours) the CLI now asks `[Y/n]` to run `labelvier setup`, so new tools, notifications and AI config from the update get installed. Before, it only said "Please restart the CLI".
- After an update from the 12-hour check, the command you typed no longer runs with the old, already loaded code. The CLI stops and asks you to run it again.
- The daily automatic update (launchd) now also checks the required tools of `labelvier setup`, not only `ai check`. When a tool is missing, the notification opens `labelvier setup` instead of `labelvier ai update`. The "updated" notification names the new version.

## [1.1.1] - 2026-10-20

### Fixed
- `core notifications` (and so `labelvier setup` / `ai update`) failed on Intel Macs and older macOS: Homebrew has no ready-made terminal-notifier there and building it needs the full Xcode.app. On those Macs it now installs the official universal build of terminal-notifier 3.1.0 from GitHub (checksum-pinned) into `~/Applications`, with a `terminal-notifier` wrapper next to brew's binaries. No Xcode needed.

## [1.1.0] - 2026-10-20

### Added
- `deploy staging` and `deploy production` purge the SiteGround cache after a successful deploy with `wp sg purge` over SSH (`DEPLOY_<ENV>_HOSTNAME/USER/PORT/PATH` from `.env`). Servers without `wp` or `wp sg` are skipped, and a failed purge never fails the deploy. Use `--skip-purge` to keep the cache.
- `ai claude install` offers to install `fa`, the Font Awesome CLI (official installer, asks `[y/N]`). `ai check` lists it as optional, so a skipped `fa` never triggers the auto-update notification.
- `labelvier siteground` creates and configures SiteGround sites through the my.siteground.com API (browser login incl. 2FA via Playwright, `create-site` with plan, app and extras). It forwards to the Node CLI in `node/siteground` and runs `npm ci` when its lockfile changed; session state lives in `~/.config/labelvier/siteground`.
- `labelvier setup` walks a new install through the required tools (Homebrew, git with the Xcode Command Line Tools, jq, nvm via Homebrew, Node.js LTS, Docker Desktop, Composer), offering `[Y/n]` to install each missing one, then sets up notifications (`core notifications`) and asks to run `ai update`. `labelvier setup tools` only does the tools. The install script and `core install` now point to it.
- `release start` falls back to a `VERSION` file in the root when there is no theme version file and no `package.json` version. It asks `[Y/n]` before bumping it.
- `release start` with a given version but no version file offers to create a `VERSION` file, so the next release can bump it.
- Auto-update "needs attention" notification opens Terminal with `labelvier ai update` when clicked, if `terminal-notifier` is installed. Without it you get the plain notification as before.
- `core notifications` installs `terminal-notifier` via Homebrew (asks `[Y/n]` first) and asks macOS for permission to show its notifications. `labelvier setup` and `core update --enable-auto` run it, and `ai check` / `ai update` flag a missing `terminal-notifier` or missing permission on macOS. When the banner style is temporary it tips to switch it to Persistent, so the update notification stays until clicked.
- `ai claude install` now installs the Claude Code `timesheet` skill (Timesheet API helper: read data, book and delete own hours) into `~/.claude/skills/timesheet` and runs `npm install` for its Playwright dependency. `ai claude uninstall` removes it and `ai check` verifies it.
- Timesheet skill (v3): "schrijf {x}u voor {y}" adds to an existing own booking instead of asking to replace it, and reports the total hours for that day.
- Version stamps (`labelvier-ai-version`) on `GLOBAL.md`, `WORDPRESS.md`, `ANGULAR.md` and the timesheet skill, plus a version-stamped managed block in `~/.claude/CLAUDE.md` for the `@labelvier/...` refs. `ai check` reports installed vs. available versions and flags outdated or unversioned copies; `ai claude install` refreshes outdated files (the old copy is kept as `.bak`) and replaces an outdated CLAUDE.md block, leaving the rest of that file untouched.
- `ai claude install` now asks for your `TIMESHEET_API_TOKEN` interactively when it is not set yet and saves it in `~/.claude/.env` (mode 600). Without a terminal it only prints the instructions. `ai check` reports whether the token is set.
- `ai claude install` offers to install npm when it is missing (`brew install nvm` + `nvm install --lts`) instead of stopping, because the toon hook needs it. It uses the same nvm and Node.js code as `labelvier setup`, adds `NVM_DIR` and the `nvm.sh` source line to `~/.zshrc` (or `~/.bash_profile`) after installing nvm, and also finds an installed but unloaded (Homebrew) nvm. `ai check` reports npm on its own line.

### Changed
- The Homebrew install question asks `[Y/n]` like the other install questions, and shows the question also when stdin is not a terminal.
- `release start` asks `[Y/n]` before bumping a root `package.json`, because that file is only the backup version source when no theme version file is found. Answering `n` still creates the release branch, but leaves `package.json` alone.
- `release start` now names the file and location in its messages ("Found version 1.0.5 in package.json in the project root", "Bump package.json in the project root from ..."), and the bump prompts no longer start with "No theme version file found".
- `release start` without a version file and without a given version now asks `[Y/n]` to create a `VERSION` file and then for the version, which becomes the release version, instead of `Version 0 is not semantic`. Answering `n` points to `labelvier release start <version>`.
- The `release finish` description and the `GLOBAL.md` template (version 2) say that `main` works as well as `master`.
- Bare `@labelvier/...` lines in `CLAUDE.md` are folded into the new managed block on the next `ai claude install`.

### Fixed
- The automatic update reported `toon`, `basecamp`, the Basecamp plugin and the caveman plugin as missing every day, because launchd ran it with a bare `PATH`. `core update --enable-auto` now writes the `PATH` of your shell into the LaunchAgent.
- The automatic update left its lock behind (`~/.labelvier-auto-update/lock`), so a second run within an hour was skipped.
- Clickable update notifications failed with `Notifications are not allowed for this application` and macOS never asked for permission. A Homebrew `terminal-notifier` run straight from the Cellar is not registered with LaunchServices; `core notifications` now launches the app once with `open` so macOS shows the permission prompt.
- `release start --force` no longer fails with `fatal: ambiguous argument 'HEAD'` in a repository without commits.
- `release start` reads the `package.json` version when `"version"` is the last key (no trailing comma). Before, this gave `xargs: unterminated quote` and no version was found.
- `ai claude install` writes `TIMESHEET_API_TOKEN` quoted in `~/.claude/.env` (and quotes an existing unquoted entry).
- Timesheet skill (v2): new `me` command; the skill now identifies the token owner first and only treats own entries as replaceable, instead of assuming every booked hour on a phase is the user's own.

## [1.0.5] - 2026-09-11

### Fixed
- `.gitignore` starts with `.*`, which swallowed `.github` as well. The release workflow added in 1.0.4 therefore never made it into the repository and no release was published for that tag. This is the first version whose tag actually carries the workflow.

## [1.0.4] - 2026-09-11

### Added
- A GitHub Release is now published for every tag. The notes come straight out of this changelog, so they cannot drift from it, and they carry the install line for that exact release.
- `scripts/install.sh` takes a version, either as an argument (`| bash -s -- 1.0.3`) or through `LABELVIER_CLI_REF`. Without one it follows `master` as before, and running it again on a pinned install moves you back to `master`.

### Fixed
- The update check no longer trips over an install that is pinned to a release. Such an install has no upstream branch, so every `rev-parse` against `@{u}` failed and the CLI asked about an update it could not perform. It now compares against the newest tag and offers to check that one out.

## [1.0.3] - 2026-09-09

### Added
- `ai claude install` now offers to install Homebrew itself (via the official install script) when it's missing, then falls through to the normal `brew install <thing>` prompt for `jq`, `rtk` and the Claude Code CLI.

## [1.0.2] - 2026-09-09

### Changed
- `scripts/install.sh` now drops into a fresh login shell after updating `$PATH`, so `labelvier`/`l4` works immediately without restarting the terminal or running `source ~/.zshrc`. Skipped in CI or piped/non-interactive installs, or when `LABELVIER_NO_EXEC` is set.

## [1.0.1] - 2026-09-09

### Added
- Braille-art logo banner (brand red) shown on the install script and the CLI's bare usage screen, with "Label Vier CLI" centered underneath.
- `labelvier ai claude install`/`uninstall` and `ai check` now also manage the caveman Claude Code plugin.

### Changed
- Rewrote the CLI's usage tagline to reflect its actual scope beyond WordPress scaffolding.

## [1.0.0] - 2026-09-09

### Added
- Moved to a new public repository, `labelvier/cli`, continuing the full history of the old `WP-Takeoff-CLI` repo.
- `labelvier` is the new canonical command name, with `l4` as a shorthand alias. `wp-takeoff` still works (it's now a symlink to the same script) but prints a deprecation notice pointing at `labelvier`/`l4`.
- `scripts/install.sh` — a non-interactive curl-installable script (`curl -fsSL .../install.sh | bash`) that clones the CLI to `~/.labelvier` and adds it to your `$PATH`.

### Changed
- `core install`/`core alias` now install to `~/.labelvier` and alias to `labelvier` instead of `~/.wp-takeoff`/`wp-takeoff`.
- README rewritten for the new repo, command names and install method.

## [0.29.0] - 2026-09-09

### Added
- Report unknown commands instead of silently showing docs
- Show fix command in ai check failures
- Install and check for rtk in Claude Code setup
- Add basecamp subcommand and consolidate status into ai check

### Changed
- Move CLAUDE.md content to labelvier/GLOBAL.md, never template CLAUDE.md (script changes)
- Move CLAUDE.md content to labelvier/GLOBAL.md, never template CLAUDE.md
- Move example.sh.tpl to templates/, allow non-interactive generate
- Share a _dispatch helper with --help support across commands
- Trim @description one-liners, document the convention

### Fixed
- Rename claude's install/uninstall so ai install can't reach them
- Actually wire rtk into Claude Code, not just install the binary

## [0.28.0] - 2026-09-08

### Added
- `wp-takeoff ai claude` command, replacing `ai toon`: `check`/`install`/`uninstall` roll out the global `~/.claude` config (`CLAUDE.md`, `labelvier/WORDPRESS.md`, `labelvier/ANGULAR.md`) from tpl templates alongside the toon hook.

### Changed
- `uninstall` now removes the config files together with the toon hook, after a confirmation prompt listing everything that will be deleted.

## [0.27.0] - 2026-09-04

### Added
- `wp-takeoff ai toon` command to install a Claude Code hook that pipes `basecamp` CLI output through the TOON formatter.

## [0.26.0] - 2026-08-18

### Added
- Add production deployment tracking with deploy live and deploy log (#4)
- Add cleanup subcommand

### Fixed
- Change 'bij' to 'by' to be in the same locale as the other comments
- Remove --yes flag from cleanup

## [0.25.0] - 2026-06-19

### Fixed
- Custom version argument ignored when no version file is found in wt release start

## [0.24.2] - 2026-06-19

### Fixed
- Issue where the wp cli wasnt found on the src server

## [0.24.1] - 2026-06-19

### Fixed
- Wrong ssh command in wt migrate

## [0.24.0] - 2026-06-16

### Added
- Add SSH alias management script

### Changed
- Allow any version for dev dependencies

### Fixed
- Better handling of release command (#3)

## [0.23.0] - 2026-05-20

### Added
- Add option for WooCommerce starter kit

## [0.22.2] - 2026-05-12

_Version bump only._

## [0.22.1] - 2026-05-06

### Fixed
- Update merge conflict message with push instruction

## [0.22.0] - 2026-05-05

### Added
- Add autocompletion setup for WordPress in Zed editor

### Changed
- Remove backticks from commit message

## [0.21.3] - 2026-05-04

### Fixed
- Return to original branch after staging deploy

## [0.21.2] - 2026-05-04

### Fixed
- Add flag to skip deploy-staging script check

## [0.21.1] - 2026-05-04

### Added
- Feature: Improved deploy staging command (#1)

## [0.21.0] - 2026-04-29

### Changed
- Merged in feature/github-update (pull request #3)

## [0.20.1] - 2026-02-20

### Added
- Add optional uploads folder migration or fallback

### Changed
- Changed repo to github

## [0.20.0] - 2026-01-13

### Added
- Skip files already in WebP format during conversion
- Add background mode for WebP conversion

### Changed
- Rename backup option and set default to no backup

### Fixed
- Improve branch checks and add error handling
- Make uploaded script executable with chmod +x

## [0.19.0] - 2025-12-23

### Added
- Add convert-to-webp image conversion command

## [0.18.0] - 2025-10-27

### Changed
- Merged in feature/vps-storage (pull request #1)

## [0.17.6] - 2025-07-22

### Changed
- Update deploy function description

### Fixed
- Add action-scheduler clean before running tasks

## [0.17.5] - 2025-07-09

### Fixed
- Improve project folder detection logic

## [0.17.4] - 2025-07-04

### Fixed
- Remove unnecessary PHP_BIN export in script

## [0.17.3] - 2025-06-27

### Fixed
- Rename cron script file and update instructions

## [0.17.2] - 2025-06-27

### Fixed
- Update PHP version to 8.2 in script

## [0.17.1] - 2025-05-20

### Changed
- Improve grep pattern for DEV_THEME_PATH
- Remove whitespace from master branch variable

## [0.17.0] - 2025-05-19

### Added
- Add checks for master and develop branches

## [0.16.0] - 2025-04-08

### Added
- Add SSH config host options for servers

## [0.15.0] - 2025-04-01

### Added
- Push to the current branch instead of master

### Changed
- Remove woocommerce installation prompt

## [0.14.3] - 2025-03-26

### Added
- Change commit message in release command to convential commits

## [0.14.2] - 2024-10-25

### Changed
- Make file path relative in release script

## [0.14.1] - 2024-10-16

### Fixed
- Fix syntax error in cron.sh script

## [0.14.0] - 2024-10-14

### Added
- Add check for empty WP_PATH in cron.sh
- Add cron job script and related deployment function

## [0.13.2] - 2024-09-24

### Fixed
- Fix typo in starterkit install function for adding WooCommerce

## [0.13.1] - 2024-09-23

### Changed
- Update deploy staging script to pull before merge

## [0.13.0] - 2024-07-19

### Changed
- Starterkit - new command update (updates dependencies and latest starter kit engine)

## [0.12.2] - 2024-04-17

### Changed
- Release - also search in style.css if style.scss is not present

## [0.12.1] - 2024-01-17

### Changed
- Remove debug exit-statement

## [0.12.0] - 2024-01-16

### Changed
- Core - colors in the CLI

## [0.11.3] - 2024-01-16

### Changed
- Migration - move wp command to a seperate variable

### Fixed
- Migrate - fix for checking display_errors = 0

## [0.11.2] - 2024-01-15

### Changed
- Migrate - bugfixes for checking for display_errors = 0

## [0.11.1] - 2023-10-23

### Changed
- Wt migrate - removed verbose output for scp
- Migration use --allow-root for wp commands

## [0.11.0] - 2023-10-04

### Added
- Added a README Added user reset after migrating local to staging

## [0.10.0] - 2023-09-28

### Added
- New command: wp-takeoff migrate staging

## [0.9.2] - 2023-09-28

### Changed
- Small htaccess and todo's for migrate

## [0.9.1] - 2023-09-18

### Changed
- Migrate - move save profile above generating ssh certificates

## [0.9.0] - 2023-09-12

### Changed
- Display_errors check fix
- Display errors = 0 (WiP)
- Multisite htaccess rewrites
- Migrate multisite htaccess rewrite (WiP)
- MIGRATION: delete wordpress-starter plugin from siteground after migration

### Fixed
- Fix debug check with display errors
- Fix sed for display_errors
- Typo fix to display_errors in wp-config

## [0.8.0] - 2023-08-21

### Added
- Feature: migration tool (migrate WordPress between 2 sites)

## [0.7.0] - 2023-06-02

### Added
- New command: wp-takeoff core generate (Generate a new command collection for wp-takeoff)

## [0.6.4] - 2023-05-12

### Fixed
- Fixed custom version release

## [0.6.3] - 2023-05-12

### Added
- Added help text to woocommerce import

## [0.6.2] - 2023-05-02

### Changed
- Show git commits after update

### Fixed
- Fix to add hardcoded version in release command, plus extra documentation

## [0.6.1] - 2023-04-25

### Changed
- Better merge-features

## [0.6.0] - 2023-04-25

### Changed
- Merge feature branches feature

## [0.5.1] - 2023-04-21

### Fixed
- Fix release cancel documentation

## [0.5.0] - 2023-04-19

### Changed
- Allow an alias to be used instead of the wp-takeoff command

## [0.4.1] - 2023-04-14

### Added
- Add checks for staging deploy to make sure the staging branch is pushed

### Changed
- Deploy - merge current branch always to staging when deploying

## [0.4.0] - 2023-03-31

### Changed
- Release: Cancel release and move commit message to release branch instead of develop

## [0.3.0] - 2023-03-29

### Added
- New deploy command which merges all feature branches in a staging branch and runs the npm run deploy-staging command after that

## [0.2.0] - 2023-03-15

### Added
- Add function `wp-takeoff starterkit fix-permissions` to fix permissions for docker container

### Changed
- Commit bump directly in seperate commit

## [0.1.1] - 2023-03-07

### Changed
- Better comments for starterkit install

## [0.1.0] - 2023-02-21

### Added
- Added support for semver release with or without additional parts (dash or space, like 1.0.0-rc1 or 1.0.0 (timestamp)

### Changed
- Release command

## [0.0.3] - 2023-02-17

### Changed
- Allow spaces in versions for release command

## [0.0.2] - 2023-02-13

### Fixed
- Fix sed for ubuntu (starterkit install)

## [0.0.1] - 2023-02-13

### Added
- Added better installation script for shell inclusion

### Changed
- Package.json support
- TODO's for Woocommerce
- Skip _flag_is_present return bool
- Ask for woocommerce support in starterkit install
- Better helpers for --flag checks
- Moved code to start function
- Version start checker
- Install function in core
- Better core update checker
- Ask for remote and don't rename folder is theme is called labelvier
- Refactor functions to include documentation, and every subfile also uses a main function now and a wrapper
- WiP subfiles with documentation
- Move update checker to seperate file
- Check for updates function
- Renamed to wp-takeoff-cli and added installer script and helper function for woocommerce scripts
- Initial commit
- First attempt for a WP Takeoff CLI (wp-pilot)

### Fixed
- Fixed woocommerce functions and helper
- Fix core updater
- Fix dynamic documentation for subfiles
- Fix rename in style.scss and _variables.scss
