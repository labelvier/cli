# Superstart

`labelvier superstart` runs a Label Vier project locally with one command after `git clone`, without
staging or live data on your laptop. You fill in only the real secrets yourself.

```bash
git clone <project> && cd <project>
labelvier superstart
```

That is all a first checkout needs. The only manual work left is the secrets you get from a colleague:
superstart stops and names them when it cannot go on without them (a required key, an npm token), and
the summary lists every key that is still empty.

A project without a `.starterkit.yml` works too: superstart detects the stack (`wp-content/`, `artisan`,
`angular.json`) and uses the defaults below. `labelvier superstart init` writes those defaults to a
manifest you can commit and adjust.

## Steps

A bare `labelvier superstart` always runs the same seven steps. Every step checks whether it is
already done and skips itself, so running the command again is safe.

| # | Step | What it does | Skipped when |
|---|---|---|---|
| 1 | doctor | Node version (from `.nvmrc`), Docker, Composer and whether this PHP fits `composer.lock`, free ports, the WordPress theme folder, a Docker project name that belongs to another folder, a valid manifest. Lists every problem with its fix, installs nothing. | never |
| 2 | env | Creates `.env` from the template; a port in it that another project already uses moves to the next free one, and a local URL moves with it. Laravel: fills an empty `APP_KEY` (like `key:generate`). Stops (exit 3) while a key from `env.required` is empty, with the template's comment above that key as hint, or while a private npm registry (FontAwesome Pro) has no token in `~/.npmrc`. | `.env` exists: a value in it is never overwritten |
| 3 | dependencies | git submodules, `npm ci` (or `npm install` without a lockfile, also in the WordPress theme), a first theme build when the theme has no `style.css` yet (a build that failed is only tried again when the theme changed, or with `fresh`), `composer install`. A broken submodule setup or a build without `style.css` is a ⚠ warning, not a silent ✓ | the install is newer than its lockfile |
| 4 | infra | `docker compose up -d`, then waits for the database (WordPress) | the containers already run |
| 5 | data | WordPress: WP-CLI install with admin user, theme and plugins active, permalinks, fixtures. Laravel: `migrate:fresh --seed`. | the database already has a site / tables (`fresh` and `db` always run it) |
| 6 | post | WordPress: uploads proxy to staging, blocks overview, Gutenberg test page. Laravel: `storage:link`, a Vite build when there is none. | every part checks itself; the blocks overview is rebuilt each run |
| 7 | run | Shows the local URL, login, page links and the keys still empty in `.env` (or expected by the compose file), then starts the dev server | `--no-run` |

The bash wrapper switches to the Node version in the project's `.nvmrc` when nvm has it, so `npm ci`
and the dev server get the right one. When nvm does not have it, doctor says so.

## Commands

| Command | |
|---|---|
| `labelvier superstart` | All steps |
| `labelvier superstart doctor` | Only step 1 |
| `labelvier superstart validate` | Only check `.starterkit.yml` against the contract below |
| `labelvier superstart init [--type wordpress\|laravel\|angular]` | Write a starter `.starterkit.yml`; the type is detected from `wp-content/`, `artisan` or `angular.json` |
| `labelvier superstart fresh [--yes]` | All steps, but empty the local database first and fill it again |
| `labelvier superstart db [--yes]` | Only empty the local database and fill it again |

`fresh` and `db` ask before they empty the local database; `--yes` skips the question (required
without a terminal). Options: `--no-run` skips the dev server. Exit codes: `0` ok, `1` failed, `3` a secret still needs a value.

## The manifest: `.starterkit.yml`

Every project has a `.starterkit.yml` in its root. It is committed, holds **no secrets**, and doubles as
documentation of how the project is put together. The command finds it from any subdirectory.

The manifest is a contract. superstart checks it on every run and stops with every problem listed
(unknown keys included) before it changes anything. Only `name` and `type` are required: the stack
runner has defaults for the rest, so a manifest only says where a project differs.

```yaml
name: example-website        # required: lowercase letters, digits, dashes
type: wordpress              # required: wordpress | laravel | angular
node: .nvmrc                 # file with the Node version; default .nvmrc when it exists
env:
  template: .env.example     # committed, with local defaults; must exist
  required:                  # secrets you fill in yourself; superstart only checks they are not empty
    - DEEPL_API_KEY
    - MOLLIE_API_KEY
data:
  strategy: fixtures         # fixtures | baseline
  generate: true             # test content from the post types, taxonomies, ACF and menus (default true)
  fixtures: dev/fixtures.yml # required for fixtures; must exist
  # baseline: <name>         # required for baseline
content:                     # wordpress only
  blocks_page: true          # page with every content block and its variations
  gutenberg_page: true       # empty Gutenberg page
uploads:                     # wordpress only
  proxy: https://staging.example.nl   # missing uploads are served from here
admin:
  user: admin
  email: dev@example.com
hooks:                       # project-specific commands, run after a step that did work
  after_env: []
  after_dependencies: []
  after_infra: []
  after_data:
    - npm run wp -- language core install nl_NL --activate
  after_post: []
start: npm run dev           # dev server; default per stack
depends_on:                  # other repos this project needs next to it
  - repo: git@github.com:labelvier/example-backend.git
    path: ../example-backend
```

`depends_on` and `data.strategy: baseline` are part of the contract already, so manifests written now
stay valid. The steps that use them are not built yet.

### Defaults per stack

| | wordpress | laravel | angular |
|---|---|---|---|
| env template | `.env.example`, else `example.env` | `.env.example` | — |
| ports checked (keys in `.env`) | `HTTP_PORT`, `DB_PORT`, `BROWSERSYNC_PORT` | `APP_PORT`, `FORWARD_DB_PORT`, `VITE_PORT` | — |
| Docker required | yes | yes | only with a compose file |
| database wait | `db` service answers `mariadb-admin ping` | — | — |
| start | `npm run dev` | `npm run dev` | `npm start` |
| URL in the summary | `DEV_HOST` + `HTTP_PORT` | `APP_URL` | `http://localhost:4200` |

## Data

The local database is filled from code, never from staging or live, and only when it is empty.

**WordPress** (WP-CLI in the `wordpress` service):

1. Waits for `wp-config.php`, then `wp core install` (or `multisite-install` when `WORDPRESS_CONFIG_EXTRA`
   defines `MULTISITE`) with the `DEV_HOST` URL, the manifest `name` as title and an admin user.
2. The admin is `admin.user` / `admin.email` from the manifest (default `admin` / `admin@example.com`). Its
   password is generated once into `SUPERSTART_ADMIN_PASSWORD` in `.env`; the summary shows the login.
3. Activates the theme from `THEME_FOLDER_NAME` and all plugins (a plugin that refuses does not stop the run),
   sets permalinks to `/%postname%/`.
4. Test content from what the project registers (`data.generate`, default on), with Faker in Dutch:
   a few terms in every public taxonomy; six items of `post` and of every public custom post type, with
   text, excerpt, featured image (local placeholders), terms and their ACF fields (flexible content gets a
   few random layouts); a few pages; a menu in every menu location the theme registers; a price on
   WooCommerce products. A post type that already has content (from fixtures) is left alone, and post types of plugins (payment forms, form builders, page builder templates) are not filled.
5. With `data.fixtures`: loads the file with [wp-cli-fixtures](https://github.com/nlemoine/wp-cli-fixtures):
   posts, pages, terms, users and ACF fields with Faker values. The package is built once with Composer on
   your machine, in `~/.cache/labelvier/superstart` (`SUPERSTART_CACHE_DIR`), and copied into the container,
   so it works with the `wp-cli.phar` the project ships and needs no git in the container.
6. A theme that still has no `style.css` (the dependencies step builds it once when it can) is not
   activated; the summary says so.

Settings that live in the database (options, language, menus) go in `hooks.after_data`, for example
`npm run wp -- option update blogdescription "Local"`.

**Laravel**: waits until `php artisan db:show` reaches the database (in the Sail container when there is one),
then `migrate:fresh --seed` on an empty database. The seeders are the project's: a project without usable
seeders needs those first.

`data.strategy: baseline` (an anonymised dump) is part of the contract but not built yet.

## Post (WordPress)

**Uploads proxy** (`uploads.proxy`): Apache rules in the wordpress container send a request for a file that
is missing under `wp-content/uploads` to staging (302). Files that exist locally are served as usual.
Nothing is downloaded. When the container is recreated the rules are gone; the next `superstart` puts them back.

**Blocks overview** (`content.blocks_page`, default on): the page `/superstart-blokken/` gets every layout
of the ACF flexible content fields on pages (the starter kit's `blocks`), filled with example values: text,
lorem ipsum, links, a local placeholder image, recent posts for relations. Every layout gets one extra row per
variation: each other choice of a select, radio or button group, a true/false switched off, an optional image
left out. The theme's own Gutenberg blocks (its `block.json` files and ACF blocks) are added with their
example attributes, styles and variations. The page is rebuilt on every run, so a new block appears by itself.

**Gutenberg test page** (`content.gutenberg_page`, default on): `/superstart-gutenberg/`, a page in the block
editor with a few core blocks. Made once; after that it is yours and never overwritten.

The summary shows both URLs. Set either key to `false` to leave the page out.

**Debug display**: when `WP_DEBUG` shows PHP notices on the page, a plugin notice before the headers breaks
redirects such as the login ("headers already sent"). The post step warns; set `WP_DEBUG=0` in `.env` and run
`docker compose up -d`, or define `WP_DEBUG_DISPLAY` false (and `WP_DEBUG_LOG` true) in the project.

## Secrets

superstart does not store, fetch or share secrets. A secret comes from a colleague, or you set it up
yourself (for example through SiteGround). That is little work and stays manual on purpose.

Most of a local `.env` is not secret (the Docker database, `localhost`) and belongs in the template.
Secret keys stay empty in the template, with a comment line above them that tells where to get one:

```dotenv
# Ask a colleague or make your own test key in the Mollie dashboard
MOLLIE_API_KEY=
```

Packages from a private npm registry need a token too. superstart recognises FontAwesome Pro
(`@fortawesome/*-pro`) and stops until `~/.npmrc` (or the project's `.npmrc`) has a token for
`npm.fontawesome.com`. Put it in `~/.npmrc` once and every project can use it.

Locally you always use **test** keys (Mollie sandbox, a DeepL free key), never production keys.

## What never goes in this repository

This CLI is public. Project names, servers, and places where secrets or dumps live belong in the
private project repositories only.
