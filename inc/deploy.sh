#!/bin/bash

deploy() (

  # Local filename to echo the documentation.
  local filename="deploy.sh"
  # get the current directory name of this file
  local current_dir=$(dirname "${BASH_SOURCE[0]}")
  # The ref holding the shared production deployment records.
  local notes_ref="refs/notes/deploys"

  # Runs the command.
  function main() {
    _dispatch "$filename" "$@"
  }

  # @function staging
  # @description merges the current branch to staging branch and deploys the staging branch  to the staging environment, then purges the SiteGround cache. With a GitOps workflow on staging, GitHub Actions deploys the push. Use --all-features to deploy all feature/ branches to staging, --skip-purge to keep the cache.
  function staging() {
    # get current branch
    local current_branch=$(git branch --list | grep \* | sed 's/\* //g')
    # GitOps project (`labelvier gitops setup`): the push to staging starts the deploy in GitHub Actions.
    local gitops=""
    _gitops_deploys_staging && gitops=1

    # on exit: stay on staging if there's a merge conflict so the user can resolve it,
    # otherwise always switch back to the original branch
    trap 'if git status | grep -q "both modified\|Unmerged paths"; then
      echo -e "${__red}Merge conflict on staging — resolve manually, then push staging before switching back: git push && git checkout $current_branch${__reset}"
    else
      git checkout "$current_branch" 2>/dev/null
    fi' EXIT

    # check if npm run deploy-staging script exists before doing anything, if --skip-deploy-staging-check is present, anywhere in the arguments, skip this check
    # if ! npm pkg get scripts | grep -q "deploy-staging"; and [[ ! " $* " == *" --skip-deploy-staging-check "* ]]; then
    if [ -z "$gitops" ] && [[ ! " $* " == *" --skip-deploy-staging-check "* ]] && ! npm pkg get scripts | grep -q "deploy-staging"; then
      echo "npm script 'deploy-staging' not found, aborting deploy"
      echo "override by using --skip-deploy-staging-check the flag"
      exit 1
    fi

    # check if there are any uncommitted changes (staged or unstaged), if so exit with message
    if [[ -n $(git status --porcelain) ]]; then
      echo "There are uncommitted changes, please commit or stash them and try again"
      exit 1
    fi

    # fetch latest remote info; abort on failure
    git fetch || { echo "git fetch failed, aborting deploy"; exit 1; }
    # always delete local staging so it can never be leading
    if git branch --list staging | grep -q staging; then
      git branch -D staging
    fi

    # (re)create local staging branch
    if git branch -r --list origin/staging | grep -q "origin/staging"; then
      # upstream staging exists: create local branch tracking it, then merge current branch in
      git checkout -b staging origin/staging || { echo "git checkout staging failed, aborting deploy"; exit 1; }
      echo "Merge $current_branch into staging"
      git merge --no-ff --no-edit "$current_branch" || { echo "git merge failed, aborting deploy"; exit 1; }
    else
      # no upstream staging: base local staging on current branch
      git checkout -b staging || { echo "git checkout -b staging failed, aborting deploy"; exit 1; }
    fi

    # check if we are on the staging branch, if not exit with message
    if [[ $(git branch --list | grep \* | sed 's/\* //g') != "staging" ]]; then
      echo "You are not on the staging branch, please check any errors and try again"
      exit 1
    fi

    # check if the --all-features flag is passed
    if [[ "$1" == "--all-features" ]]; then
      # if so, deploy all feature branches to staging
      echo "Deploying all feature branches to staging"
      # get all feature branches
      local feature_branches=$(git branch --list "feature/*" | sed 's/.*feature\///g')
      # loop through all feature branches
      for feature_branch in $feature_branches; do
        # merge the feature branch into staging; skip current branch (already merged above)
        if [[ "feature/$feature_branch" != "$current_branch" ]]; then
          echo "Merge feature/$feature_branch into staging"
          git merge --no-ff --no-edit "feature/$feature_branch" || { echo "git merge feature/$feature_branch failed, aborting deploy"; exit 1; }
        fi
      done
    fi

    # check if we have a merge conflict, if so exit with message
    if [[ $(git status | grep "both modified") ]]; then
      echo "There is a merge conflict, please resolve it and try again"
      exit 1
    fi

    # force-with-lease: safe force push since we always rebuild staging from origin
    git push --force-with-lease origin staging || { echo "git push failed, aborting deploy"; exit 1; }

    if [ -n "$gitops" ]; then
      # The deploy runs in GitHub Actions now; purging here would run before it is done.
      echo -e "${__green}Pushed staging: GitHub Actions deploys it.${__reset} Follow it with: gh run watch"
    else
      # deploy to staging
      npm run deploy-staging || { echo "npm run deploy-staging failed, aborting deploy"; exit 1; }

      _flag_is_present "skip-purge" "$@" || _purge_siteground_cache "STAGING"
    fi

    # return to original branch
    git checkout "$current_branch" || { echo "git checkout $current_branch failed, please check the state of your repository and try again"; exit 1; }
  }

  # Succeeds when .github/workflows/deploy-staging.yml deploys on a push to the staging branch.
  function _gitops_deploys_staging() {
    grep -Eqs '^[[:space:]]*branches:.*[[ ,]staging[] ,]' .github/workflows/deploy-staging.yml
  }

  # @function production
  # @description Deploys the current branch to the production environment with the local `npm run deploy` script and keeps track of who deployed what and when. Only allowed from master/main or a release/* branch. Purges the SiteGround cache afterwards. Use --force to skip the branch, working directory and remote checks, --yes to skip the confirmation, --skip-deploy-check to skip the npm script check and --skip-purge to keep the cache.
  function production() {
    # check if we are in a git repository
    if [ ! -d .git ]; then
      echo "You are not in a git repository, exiting."
      exit 1
    fi

    # check if the npm run deploy script exists. Match on '"deploy":' so deploy-staging does not count as a match.
    if ! _flag_is_present "skip-deploy-check" "$@" && ! npm pkg get scripts | grep -q '"deploy":'; then
      echo "npm script 'deploy' not found, aborting deploy"
      echo "override by using the --skip-deploy-check flag"
      exit 1
    fi

    # check if there are any uncommitted changes (staged or unstaged), if so exit with message
    if ! _flag_is_present "force" "$@" && [ -n "$(git status --porcelain)" ]; then
      echo "There are uncommitted changes, please commit or stash them. Or use --force to ignore this."
      exit 1
    fi

    # deploying to production is only allowed from master/main or a release branch, release.sh handles the merging
    local branch=$(git rev-parse --abbrev-ref HEAD)
    if ! _flag_is_present "force" "$@" \
      && [ "$branch" != "master" ] && [ "$branch" != "main" ] \
      && [[ ! $branch =~ ^.*release\/.*$ ]]; then
      echo "You are on $branch. Only deploy production from master/main or a release/* branch, or use --force."
      exit 1
    fi

    # fetch latest remote info; abort on failure
    git fetch || { echo "git fetch failed, aborting deploy"; exit 1; }

    # compare with the upstream branch when there is one. Release branches are often local only, so only warn there.
    if git rev-parse --abbrev-ref '@{u}' > /dev/null 2>&1; then
      if [ "$(git rev-parse HEAD)" != "$(git rev-parse '@{u}')" ] && ! _flag_is_present "force" "$@"; then
        echo "$branch differs from its remote, please push or pull first. Or use --force to ignore this."
        exit 1
      fi
    else
      echo -e "${__red}Warning: $branch has no upstream, deploying unpushed local commits.${__reset}"
    fi

    # collect the information we want to keep track of
    local version
    if [[ $branch =~ ^.*release\/.*$ ]]; then
      # the release tag is only created by 'release finish', so take the version from the branch name
      version="${branch##*/}"
    else
      version=$(git describe --tags --abbrev=0 2>/dev/null || echo "unknown")
    fi
    local commit=$(git rev-parse --short HEAD)
    local deployer="$(git config user.name) <$(git config user.email)>"
    local project=$(basename "$(pwd)")

    # confirm the deployment because this goes straight to production
    echo -e "${__bold}Deploying to the production environment:${__reset}"
    echo -e "  Project: $project"
    echo -e "  Version: $version"
    echo -e "  Branch:  $branch ($commit)"
    echo -e "  By:      $deployer"
    if ! _flag_is_present "yes" "$@"; then
      read -p "Deploy this to the LIVE environment? [y/N] " -n 1 -r
      echo ""
      if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        echo "Aborting deploy."
        exit 1
      fi
    fi

    # deploy to production, but keep the exit code so a failed deployment gets logged as well
    npm run deploy
    local deploy_status=$?

    # log the deployment. A logging problem may never change the outcome of the deployment itself.
    if [ "$deploy_status" -eq 0 ]; then
      _log_deploy "success" "$version" "$commit" "$branch" "$deployer"
      echo -e "${__green}Deployed $project $version to the production environment.${__reset}"
      _flag_is_present "skip-purge" "$@" || _purge_siteground_cache "PRODUCTION"
    else
      _log_deploy "failed" "$version" "$commit" "$branch" "$deployer"
      echo -e "${__red}npm run deploy failed with exit code $deploy_status.${__reset}"
    fi

    exit $deploy_status
  }

  # @function setup <staging|production> <domain>
  # @description Fills DEPLOY_STAGING_* or DEPLOY_PRODUCTION_* (hostname, user, port, theme path) in the project .env from SiteGround and authorizes your SSH key when it cannot log in yet. Use --path to set the path yourself, --ssh-key <file.pub> for another key, --yes to skip the questions.
  function setup() {
    local stage="$1" domain="$2"
    local usage="Usage: labelvier deploy setup <staging|production> <domain> [--path <path>] [--ssh-key <file.pub>] [--yes]"
    local prefix
    case "$stage" in
      staging) prefix="DEPLOY_STAGING" ;;
      production) prefix="DEPLOY_PRODUCTION" ;;
      *) echo "$usage"; exit 1 ;;
    esac

    # flags after the two positional arguments
    local path="" key_file="" yes=""
    [ $# -ge 2 ] || { echo "$usage"; exit 1; }
    shift 2
    while [ $# -gt 0 ]; do
      case "$1" in
        --path) path="$2"; shift ;;
        --path=*) path="${1#--path=}" ;;
        --ssh-key) key_file="$2"; shift ;;
        --ssh-key=*) key_file="${1#--ssh-key=}" ;;
        --yes|-y) yes=1 ;;
        *) echo -e "${__red}✗ Unknown option: $1${__reset}"; echo "$usage"; exit 1 ;;
      esac
      shift
    done

    # Accept a URL as well (https://www.example.nl/): SiteGround knows the site by its bare domain.
    domain=$(echo "$domain" | tr '[:upper:]' '[:lower:]' | sed -E 's#^[a-z]+://##; s#/.*$##; s#^www\.##')
    # The domain ends up in the SiteGround API and in a remote shell command: only plain host names.
    if ! [[ "$domain" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]]; then
      echo "$usage"
      exit 1
    fi

    if [ ! -f .env ]; then
      echo -e "${__red}✗ No .env in $(pwd). Run this from the project root.${__reset}"
      exit 1
    fi

    # 1. Hostname, user and port: `siteground site:ssh` prints "ssh -p <port> <user>@<host>".
    local sg="${DEPLOY_SITEGROUND:-siteground}" target host user port
    echo "Looking up $domain in SiteGround..."
    target=$($sg site:ssh "$domain" </dev/null | sed -n 's/^ssh -p \([0-9]*\) \([^@ ]*\)@\([^ ]*\)$/\1 \2 \3/p' | head -n 1)
    if [ -z "$target" ]; then
      echo -e "${__red}✗ SiteGround does not know $domain (or you are not logged in). Check: labelvier siteground login, labelvier siteground sites${__reset}"
      exit 1
    fi
    port=$(echo "$target" | cut -d' ' -f1)
    user=$(echo "$target" | cut -d' ' -f2)
    host=$(echo "$target" | cut -d' ' -f3)
    echo -e "${__green}✔${__reset} $domain: $user@$host, port $port"

    # 2. SSH login: authorize the key through SiteGround when it cannot log in yet.
    local ssh_extra=()
    [ -n "$key_file" ] && ssh_extra=(-i "${key_file%.pub}" -o IdentitiesOnly=yes)
    if _setup_ssh true; then
      echo -e "${__green}✔${__reset} Your SSH key can log in"
    else
      echo "Your SSH key cannot log in on $domain yet."
      if [ -z "$yes" ] && ! _setup_ask "Authorize ${key_file:-your default public key} on $domain through SiteGround now?"; then
        echo -e "${__red}✗ Without a login the theme path cannot be checked. Authorize it later with: labelvier siteground site:ssh-key $domain${__reset}"
        exit 1
      fi
      $sg site:ssh-key "$domain" --no-ssh-alias ${key_file:+--ssh-key "$key_file"} </dev/null || {
        echo -e "${__red}✗ Authorizing the key failed.${__reset}"
        exit 1
      }
      # SiteGround can take a moment to apply a new key.
      local attempt
      for attempt in 1 2 3 4 5 6; do
        _setup_ssh true && break
        [ "$attempt" -eq 6 ] && {
          echo -e "${__red}✗ Still cannot log in as $user@$host. SiteGround can take a minute to apply a new key; run this again.${__reset}"
          exit 1
        }
        sleep "${DEPLOY_SETUP_RETRY_DELAY:-10}"
      done
      echo -e "${__green}✔${__reset} Your SSH key can log in"
    fi

    # 3. Path: the theme folder in the SiteGround layout, ~/www/<domain>/public_html/wp-content/themes/<theme>.
    #    Absolute, because the cache purge runs `cd '<path>'` and a quoted ~ is not expanded.
    if [ -z "$path" ]; then
      local remote home themes theme base
      remote=$(_setup_ssh 'printf "%s\n" "$HOME"; cd "$HOME/www/'"$domain"'/public_html/wp-content/themes" 2>/dev/null || exit 0; for d in */; do [ -d "$d" ] && printf "%s\n" "${d%/}"; done')
      home=$(echo "$remote" | head -n 1)
      themes=$(echo "$remote" | tail -n +2)
      if [ -z "$home" ]; then
        echo -e "${__red}✗ Could not read the home folder on $host. Pass the path yourself with --path.${__reset}"
        exit 1
      fi
      base="$home/www/$domain/public_html/wp-content/themes"

      # The local theme: the last folder of DEV_THEME_PATH, else THEME_FOLDER_NAME.
      theme=$(_env_value DEV_THEME_PATH)
      theme="${theme%/}"
      theme="${theme##*/}"
      [ -z "$theme" ] && theme=$(_env_value THEME_FOLDER_NAME)

      if [ -z "$theme" ]; then
        if [ -n "$yes" ] || [ -z "$themes" ]; then
          echo -e "${__red}✗ No DEV_THEME_PATH or THEME_FOLDER_NAME in .env. Pass the path yourself with --path.${__reset}"
          exit 1
        fi
        echo "Themes on the server:"
        echo "$themes" | sed 's/^/  /'
        read -r -p "Theme folder to deploy to: " theme || exit 1
        if [ -z "$theme" ] || [[ "$theme" == */* ]]; then
          echo -e "${__red}✗ '$theme' is not a theme folder name.${__reset}"
          exit 1
        fi
      fi

      if [ -z "$themes" ]; then
        echo -e "${__red}!${__reset} No themes found in $base: is WordPress installed on $domain?"
      elif ! echo "$themes" | grep -qxF "$theme"; then
        echo -e "${__red}!${__reset} Theme '$theme' is not on the server yet, the first deploy puts it there."
      fi
      path="$base/$theme"
    fi

    # 4. Show what changes in .env and write it.
    local keys=("${prefix}_HOSTNAME" "${prefix}_USER" "${prefix}_PORT" "${prefix}_PATH")
    local values=("$host" "$user" "$port" "$path")
    local i current changed=""
    echo -e "${__bold}$prefix in .env:${__reset}"
    for i in 0 1 2 3; do
      current=$(_env_value "${keys[$i]}")
      if [ "$current" = "${values[$i]}" ]; then
        echo "  ${keys[$i]}=${values[$i]}"
      else
        changed=1
        echo -e "  ${__green}${keys[$i]}=${values[$i]}${__reset}${current:+  (was: $current)}"
      fi
    done
    if [ -z "$changed" ]; then
      echo -e "${__green}✔${__reset} .env is already up to date."
      exit 0
    fi
    if [ -z "$yes" ] && ! _setup_ask "Write these to .env?"; then
      echo "Nothing written."
      exit 1
    fi
    for i in 0 1 2 3; do
      _set_env_value "${keys[$i]}" "${values[$i]}"
    done
    echo -e "${__green}✔${__reset} .env updated. Deploy with: labelvier deploy $stage"
  }

  # ssh to the target of `setup` ($host, $user, $port, $ssh_extra) without ever asking for a password.
  function _setup_ssh() {
    command ssh -n -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 \
      -p "$port" ${ssh_extra[@]+"${ssh_extra[@]}"} "$user@$host" "$@"
  }

  # Ask a yes/no question on stdin, yes by default. No answer at all (no stdin) counts as no.
  function _setup_ask() {
    local answer
    read -r -p "$1 [Y/n] " answer || { echo ""; return 1; }
    case "$answer" in
      [nN]*) return 1 ;;
    esac
  }

  # Set KEY=value in .env: replaces every KEY= (or bare KEY) line, appends the key when it is not there.
  # Rewrites the file in place, so its permissions stay as they are.
  function _set_env_value() {
    local key="$1" value="$2" tmp
    tmp=$(mktemp) || return 1
    if grep -qE "^$key(=|\$)" .env; then
      awk -v k="$key" -v v="$value" '$0 == k || index($0, k "=") == 1 { print k "=" v; next } { print }' .env > "$tmp"
    else
      cat .env > "$tmp"
      [ -s .env ] && [ -n "$(tail -c 1 .env)" ] && echo "" >> "$tmp"
      echo "$key=$value" >> "$tmp"
    fi
    cat "$tmp" > .env
    rm -f "$tmp"
  }

  # Read one value from the project .env without sourcing it (quotes stripped).
  function _env_value() {
    [ -f .env ] || return 1
    grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
  }

  # Purge the SiteGround cache of the server we just deployed to, via `wp sg purge`
  # (SiteGround Optimizer). Skips quietly when the server has no wp or no `wp sg`, so
  # non-SiteGround hosts are unaffected. A failed purge never fails the deployment.
  function _purge_siteground_cache() {
    local environment="$1"
    local hostname=$(_env_value "DEPLOY_${environment}_HOSTNAME")
    local user=$(_env_value "DEPLOY_${environment}_USER")
    local port=$(_env_value "DEPLOY_${environment}_PORT")
    local path=$(_env_value "DEPLOY_${environment}_PATH")

    if [ -z "$hostname" ] || [ -z "$user" ] || [ -z "$path" ]; then
      echo "No DEPLOY_${environment}_HOSTNAME/USER/PATH in .env, skipping the cache purge."
      return 0
    fi

    # wp-cli walks up from the theme path to find WordPress, so cd'ing into the deploy path is enough.
    echo "Purging the SiteGround cache on $hostname..."
    command ssh ${port:+-p "$port"} -o ConnectTimeout=10 "$user@$hostname" \
      "cd '$path' 2>/dev/null || exit 3; command -v wp >/dev/null 2>&1 || exit 4; wp help sg >/dev/null 2>&1 || exit 5; wp sg purge"
    case $? in
      0) echo -e "${__green}SiteGround cache purged.${__reset}" ;;
      3) echo -e "${__red}Could not find $path on $hostname, cache not purged.${__reset}" ;;
      4) echo "No wp-cli on $hostname, skipping the cache purge." ;;
      5) echo "No 'wp sg' (SiteGround Optimizer) on $hostname, skipping the cache purge." ;;
      *) echo -e "${__red}Purging the SiteGround cache failed, purge it manually: wp sg purge${__reset}" ;;
    esac
    return 0
  }

  # @function log <optional-amount>
  # @description Shows the production deployments of this project, latest first. The default amount is 20.
  function log() {
    local amount="${1:-20}"

    # check if we are in a git repository
    if [ ! -d .git ]; then
      echo "You are not in a git repository, exiting."
      exit 1
    fi

    # notes are not fetched by default, so ask for the ref explicitly
    _fetch_deploy_notes

    # check if there is anything logged at all
    if [ -z "$(git notes --ref=deploys list 2>/dev/null)" ]; then
      echo "No production deployments logged for this project yet."
      exit 0
    fi

    # every record starts with an ISO timestamp, so a reverse sort gives us the latest deployments first
    echo -e "${__bold}Production deployments of $(basename "$(pwd)"):${__reset}"
    git notes --ref=deploys list | awk '{print $2}' | while read -r noted_commit; do
      git notes --ref=deploys show "$noted_commit"
    done | sort -r | head -n "$amount"
  }

  # Fetch the notes ref, forced so a record from a parallel deploy can never be overwritten by ours.
  function _fetch_deploy_notes() {
    git fetch -q origin "+$notes_ref:$notes_ref" 2> /dev/null
  }

  # Append a deployment record to the shared notes ref and push it to origin.
  function _log_deploy() {
    local status="$1"
    local record="$(date -u +%Y-%m-%dT%H:%M:%SZ) | production | $2 | $3 | $4 | $5 | $status"

    # retry once, a deployment from a colleague can win the race for the notes ref
    if _write_deploy_note "$record" || _write_deploy_note "$record"; then
      return 0
    fi

    # never fail the deployment over a logging problem, hand the record to the user instead
    echo -e "${__red}Could not store the deployment record, please pass it on manually:${__reset}"
    echo "$record"
  }

  # Write a single record to the notes ref and publish it.
  function _write_deploy_note() {
    local record="$1"

    _fetch_deploy_notes
    # only append when the record is not already there, so a retry after a failed push cannot duplicate it
    if ! git notes --ref=deploys show HEAD 2> /dev/null | grep -qF "$record"; then
      git notes --ref=deploys append -m "$record" || return 1
    fi
    git push -q origin "$notes_ref" 2> /dev/null || return 1
  }

  main "$@"
)
