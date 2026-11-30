<img src="assets/logo.svg" width="300" height="100" alt="Label Vier">

# Label Vier CLI

The Label Vier CLI (`labelvier`, shorthand `l4`) is a command line interface
for the Label Vier WordPress Starter Kit. It helps you install the starter
kit, manage your WordPress projects, run releases, and more.

> `wp-takeoff` was the old name for this tool. It still works — it's a
> symlink to the same script — but prints a deprecation notice pointing at
> `labelvier`/`l4`. New scripts and aliases should use `labelvier` or `l4`.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/labelvier/cli/master/scripts/install.sh | bash
```

This clones the CLI to `~/.labelvier`, adds it to your `$PATH`, and drops you
into a fresh shell so `labelvier`/`l4` works right away — no manual restart
needed. It follows `master`, so you always get the newest release and the
update checker keeps offering new ones.

### Pinning a release

Every release has its own install line, listed in the release notes:

```sh
curl -fsSL https://raw.githubusercontent.com/labelvier/cli/1.0.3/scripts/install.sh | bash -s -- 1.0.3
```

The ref in the URL only picks which installer you download; the version
argument is what decides which version ends up in `~/.labelvier`. Passing both
keeps the two in step. `LABELVIER_CLI_REF=1.0.3` does the same thing as the
argument.

A pinned install sits on a detached HEAD. The update checker notices that and
compares against the newest tag instead of the branch, so it still tells you
when a new release is out. Running the plain install line again moves you back
to `master`.

Prefer to do it by hand? Clone the repo yourself and run `core install`
from inside it:

```sh
git clone git@github.com:labelvier/cli.git
cd cli
./labelvier core install
```

### Setup

After installing, run:

```sh
labelvier setup
```

It checks the tools the CLI needs (Homebrew, git, jq, nvm and Node.js, Docker,
Composer), offers to install what is missing (nvm via `brew install nvm`, which
also adds the nvm lines to your `~/.zshrc`), sets up clickable update
notifications (`terminal-notifier`) and then offers to check and install the
AI setup (`labelvier ai update`). Nothing is installed without your yes. Run
`labelvier setup tools` to only check the tools.

Want an even shorter alias (e.g. `wt`)? Run:

```sh
labelvier core alias
```

### Documentation

Running `labelvier` (or `l4`) with no arguments lists all available
commands. Running any command without arguments lists all available
subcommands for it — e.g. `labelvier core` lists everything under `core`.

`l4 --version` (or `-v`) prints the installed version. `l4 changelog` opens
the changelog in a pager (like `man`; `q` quits, `$PAGER` is honoured). Piped
output is plain text.

### Install the WordPress starter kit

Run this from the folder where all your projects live:

```sh
labelvier starterkit install
```

### GitOps (Laravel on SiteGround)

`labelvier gitops setup` walks you through GitOps for a Laravel project: every PR
merged into the base branch is merged into `staging` and deployed with Deployer
by GitHub Actions. Run it from the project:

```sh
labelvier gitops setup     # wizard: project files, server, deploy key, public_html symlink, GitHub secrets, first deploy
labelvier gitops deployer  # only deploy.php: the SiteGround Deployer config with recipe/laravel.php, for a project that has none
labelvier gitops tests     # run the local tests in GitHub Actions too: before each deploy and/or on every opened or updated PR
labelvier gitops status    # what is in place, whether the workflows are live on origin, and the state of the tests
```

The app `.env` stays on the server (`shared/.env`) and is never sent to GitHub;
GitHub only gets the deploy key and the SSH target. An existing `public_html`
directory is moved aside (or deleted after typing the domain), never silently.

### Superstart

`labelvier superstart` runs a project locally with one command after
`git clone`: doctor, `.env` from the template (with free ports), dependencies,
Docker, a filled database and the dev server. You only fill in the secrets you
get from a colleague; superstart names them. It also works before a project
has a manifest. Every step skips itself when it is already done, so running it
again is safe. The project describes what it needs in a `.starterkit.yml`;
`docs/superstart.md` has the steps and the manifest contract. It is a Node CLI
in `node/superstart`.

```sh
labelvier superstart init      # once per project: write a starter .starterkit.yml
labelvier superstart           # all steps; stops when a secret in .env still needs a value
labelvier superstart doctor    # only check Node, Docker, Composer, ports and the manifest
labelvier superstart validate  # only check .starterkit.yml
labelvier superstart fresh     # empty the local database and fill it again (asks first)
```

The database is filled from code: a WP-CLI install with an admin user and
test content generated from the project's post types, taxonomies, ACF fields
and menus (Faker, Dutch) for WordPress, `migrate:fresh --seed` for Laravel. The
post step adds an uploads proxy to staging and, for WordPress, a page with
every content block and its variations plus a Gutenberg test page.
superstart never fetches or stores secrets.

### SiteGround

`labelvier siteground` creates and configures SiteGround sites through the
same API as my.siteground.com. It is a Node CLI in `node/siteground`; the
first run installs its dependencies.

```sh
labelvier siteground login        # browser opens, log in incl. 2FA
labelvier siteground create-site  # asks for domain, plan, app and extras
labelvier siteground              # all commands
```

The session and generated passwords are stored in
`~/.config/labelvier/siteground` (override with `SG_STATE_DIR`).

`labelvier siteground setup` stores your email and password, and optionally
the TOTP secret (base32 from the authenticator setup), in
`~/.config/labelvier/siteground/.env` (chmod 600). After that `login` fills
the form in by itself; without the secret you still type the 2FA code. Without
setup, `login` just opens the browser for you. A reCAPTCHA or a missing value
is left for you in the browser window. `logout` removes the session and browser
profile; `logout --forget` also the stored credentials.

### Uptime Kuma

`labelvier uptime-kuma` manages the monitors on
[status.labelvier.nl](https://status.labelvier.nl) through the same Socket.IO
API as its web interface. It is a Node CLI in `node/uptime-kuma` and replaces
the `uptime-kuma` script in the uptime-kuma Docker project.

```sh
labelvier uptime-kuma login                          # once; stores a token, not the password
labelvier uptime-kuma list --domain example.com      # domain incl. subdomains and www
labelvier uptime-kuma add https://example.com        # HTTP monitor: 300s, HEAD, default notifications
labelvier uptime-kuma pause --id 12,13               # writes list the monitors and ask first
labelvier uptime-kuma delete --domain old-site.nl
labelvier uptime-kuma set-interval 300 --all --yes
labelvier uptime-kuma                                # all commands and filters
```

`login` takes the CLI user (`USERNAME`/`PASSWORD`) from
`~/Sites/uptime-kuma/.env` when you have that checkout (`--from-env <file>` for
another file), and asks otherwise. Only those two keys are read: the rest of that
file is server configuration such as the database root password. The login is
swapped for a token in `~/.config/labelvier/uptime-kuma/.env` (chmod 600,
override the directory with `KUMA_STATE_DIR`). A password change on the server
invalidates the token. Without a (working) token every command explains where
the login is and offers to log in right away. For CI, pass `KUMA_TOKEN` or
`KUMA_USERNAME` + `KUMA_PASSWORD` (and `KUMA_URL`): the same keys as in the
stored file, like `SG_LOGIN_*` for siteground.
