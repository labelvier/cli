#!/bin/bash

cron() (

  # Local filename to echo the documentation.
  local filename="cron.sh"
  # get the current directory name of this file
  local current_dir=$(dirname "${BASH_SOURCE[0]}")

  # Runs the command.
  function main() {
    _dispatch "$filename" "$@"
  }

  # @function deploy
  # @description Deploy the cron job to a server: upload run_cron_jobs.sh, set DISABLE_WP_CRON and offer to add the cron through SiteGround. Args: <ssh-host> [--every 5|15] [--yes] [--force]; an existing runner job is skipped unless --force replaces it, the interval is asked when omitted and the schedule starts at a random minute offset so sites do not all fire at :00.
  function deploy() {
    # Check if we have a second argument
    if [ $# -eq 0 ]; then
      echo "Please provide a ssh host to deploy to."
      exit 1
    fi
    SSH=$1
    shift

    local interval="" assume_yes="" force=""
    _cron_parse_options "$@"

    # try to login to $SSH and travel to the project folder
    # find the project folder
    WP_PATH=$(ssh $SSH "find /home/customer/www/*/public_html -maxdepth 0 | grep -E 'public_html$' | head -n 1")
    if [[ -z "$WP_PATH" ]]; then
      echo "No project folder found. Exiting."
      exit 1
    fi
    ssh $SSH "cd $WP_PATH && wp config set DISABLE_WP_CRON true --raw"
    # upload the run_cron_jobs.sh.tpl file to the server
    scp $current_dir/../templates/run_cron_jobs.sh.tpl $SSH:/home/customer/run_cron_jobs.sh
    # add chmod +x to the uploaded file
    ssh $SSH "chmod +x /home/customer/run_cron_jobs.sh"
    echo -e "${__green}${__bold}Success!${__reset} The cron runner is on the server."

    # The site's domain is the folder name: /home/customer/www/<domain>/public_html.
    local domain
    domain=$(echo "$WP_PATH" | sed -n 's#^/home/customer/www/\([^/]*\)/public_html$#\1#p')
    if ! _set_siteground_cron "$domain"; then
      echo -e "${__bold}Add the following cronjob to the server:${__reset}"
      echo -e "${__blue}$cron_schedule $cron_command${__reset}"
    fi
  }

  # @function interval
  # @description Change how often the cron runner of a SiteGround site runs, without SSH: with --force it adds the runner job at the new interval (random start minute) and then removes the old one. Args: <domain> [--every 5|15] [--yes] [--force]; without --force an existing runner job is kept, the runner must already be on the site (cron deploy).
  function interval() {
    if [ $# -eq 0 ] || [[ "$1" == --* ]]; then
      echo "Please provide the domain of the site."
      exit 1
    fi
    local domain="$1"
    shift

    local interval="" assume_yes="" force=""
    _cron_parse_options "$@"

    _set_siteground_cron "$domain" replace-only || exit 1
  }

  local cron_schedule
  local cron_command="/bin/bash /home/customer/run_cron_jobs.sh"

  # Asks how often the cron should run when --every is not given; defaults to
  # 5 without a terminal. Tests override this like _confirm.
  function _cron_ask_interval() {
    if ! (: < /dev/tty) 2>/dev/null; then
      echo "No terminal to ask on, defaulting to every 5 minutes." >&2
      echo 5
      return
    fi
    local answer
    read -p "Run the cron every how many minutes? [5/15] " answer < /dev/tty
    echo "${answer:-5}"
  }

  # Parses [--every 5|15] [--yes] [--force] into the caller's interval,
  # assume_yes, force and cron_schedule. The interval is asked when omitted; the schedule starts at a
  # random minute offset so sites do not all fire at the same minute.
  function _cron_parse_options() {
    local every=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --every)
          if [ $# -lt 2 ]; then
            echo -e "${__red}✗${__reset} --every needs a value: 5 or 15."
            exit 1
          fi
          every="$2"
          shift 2
          ;;
        --every=*)
          every="${1#*=}"
          shift
          ;;
        --yes|-y)
          assume_yes=1
          shift
          ;;
        --force)
          force=1
          shift
          ;;
        *)
          echo -e "${__red}✗${__reset} Unknown argument: $1"
          exit 1
          ;;
      esac
    done

    # CRON_EVERY overrides the question (tests).
    interval="${CRON_EVERY:-$every}"
    if [[ -z "$interval" ]]; then
      interval=$(_cron_ask_interval)
    fi
    case "$interval" in
      5|15) ;;
      *)
        echo -e "${__red}✗${__reset} Invalid interval '$interval', choose 5 or 15."
        exit 1
        ;;
    esac

    # Random start minute within the interval, a bash builtin so no extra
    # process runs: every 15 min with offset 1 fires at :01, :16, :31, :46.
    # CRON_OFFSET pins the offset (tests).
    local offset="${CRON_OFFSET:-$(( RANDOM % interval + 1 ))}"
    case "$offset" in
      ''|*[!0-9]*)
        echo -e "${__red}✗${__reset} Invalid offset '$offset'."
        exit 1
        ;;
    esac
    if [ "$offset" -lt 1 ] || [ "$offset" -gt "$interval" ]; then
      echo -e "${__red}✗${__reset} Offset $offset is outside 1-$interval."
      exit 1
    fi
    cron_schedule="${offset}-59/${interval} * * * *"
  }

  # The interval in minutes of a cron minute field that runs every hour:
  # "*/15" and "1-59/15" give 15, "*" gives 1; anything else prints nothing.
  function _cron_minute_interval() {
    case "$1" in
      '*') echo 1 ;;
      '*/'*) echo "${1#*/}" ;;
      *-59/*) echo "${1#*/}" ;;
    esac
  }

  # Puts the runner's cron job on a site through `labelvier siteground site:cron`.
  # No runner job yet: adds one (unless mode is replace-only). A runner job at
  # another interval: skipped, unless force is set; then adds the new one first
  # and removes the old ones, so the site never goes without a cron. Already at
  # this interval: changes nothing.
  # Asks first unless assume_yes is set. Returns 0 when the site runs the
  # runner at $interval minutes, 1 otherwise. Override the siteground command
  # with CRON_SITEGROUND (tests).
  function _set_siteground_cron() {
    local domain="$1" mode="${2:-}" sg="${CRON_SITEGROUND:-siteground}" jobs runners
    # The domain goes to the SiteGround API: only plain host names.
    if ! [[ "$domain" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then
      echo -e "${__red}✗${__reset} Invalid domain '$domain'."
      return 1
    fi

    if [[ "$mode" != replace-only && -z "$assume_yes" ]]; then
      _confirm "Add this cron job to $domain through SiteGround now?" || return 1
    fi

    if ! jobs=$($sg site:cron "$domain" --json); then
      echo -e "${__red}✗${__reset} Could not read the cron jobs of $domain. Logged in? Check: labelvier siteground session:status"
      return 1
    fi
    # One line per runner job: "<id> <minute field>".
    if ! runners=$(jq -r --arg cmd "$cron_command" '.[] | select(.cmd == $cmd) | "\(.id) \(.min)"' <<< "$jobs"); then
      echo -e "${__red}✗${__reset} Could not parse the cron jobs of $domain."
      return 1
    fi

    if [[ -z "$runners" ]]; then
      if [[ "$mode" == replace-only ]]; then
        echo -e "${__red}✗${__reset} $domain has no $cron_command cron job. Put the runner on the site first: labelvier cron deploy <ssh-host>"
        return 1
      fi
      if ! $sg site:cron "$domain" --add "$cron_command" --at "$cron_schedule"; then
        echo -e "${__red}✗${__reset} Adding the cron job to $domain failed."
        return 1
      fi
      return 0
    fi

    # Already done when there is exactly one runner job at this interval with
    # its own start minute ("3-59/5"). "*/5" fires at the same minute on every
    # site, so --force spreads it too. SiteGround does not add a job that
    # already exists with the same schedule, so a runner job at exactly the new
    # minute field is kept, not removed.
    local new_min="${cron_schedule%% *}" old_ids="" old_mins="" id min same=0 count=0
    while read -r id min; do
      count=$((count + 1))
      old_mins="$old_mins $min"
      [[ "$min" != "$new_min" ]] && old_ids="$old_ids $id"
      [[ "$min" =~ ^[0-9]+-59/[0-9]+$ && "$(_cron_minute_interval "$min")" == "$interval" ]] && same=$((same + 1))
    done <<< "$runners"
    if [[ $count -eq 1 && $same -eq 1 ]]; then
      echo -e "${__green}✓${__reset} $domain already runs $cron_command every $interval minutes (minute ${old_mins# }), nothing changed."
      return 0
    fi

    # Standard is skip: an existing runner job is only replaced with --force.
    if [[ -z "$force" ]]; then
      echo -e "${__green}✓${__reset} $domain already runs $cron_command (minute ${old_mins# }), nothing changed. Use --force to replace it with every $interval minutes."
      return 0
    fi

    if [[ "$mode" == replace-only && -z "$assume_yes" ]]; then
      _confirm "Change the cron runner of $domain to every $interval minutes ($cron_schedule)?" || return 1
    fi
    if ! $sg site:cron "$domain" --add "$cron_command" --at "$cron_schedule"; then
      echo -e "${__red}✗${__reset} Adding the new cron job to $domain failed, the old one is unchanged."
      return 1
    fi
    # SiteGround renumbers the jobs after a delete, so a lower id stays valid
    # only when the higher ones go first.
    for id in $(tr ' ' '\n' <<< "$old_ids" | sort -rn); do
      if ! $sg site:cron "$domain" --remove "$id" --yes; then
        echo -e "${__red}✗${__reset} Removing old cron job #$id from $domain failed: the runner now runs twice. Remove it with: labelvier siteground site:cron $domain --remove $id"
        return 1
      fi
    done
    echo -e "${__green}✓${__reset} $domain now runs $cron_command every $interval minutes ($cron_schedule)."
  }

  main "$@"
)
