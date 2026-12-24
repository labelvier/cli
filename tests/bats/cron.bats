#!/usr/bin/env bats
# inc/cron.sh: deploys the cron runner to a SiteGround host over ssh/scp.
# Every remote command is stubbed; the tests assert on the recorded calls.

load test_helper
setup() {
  setup_sandbox
  # Default remote: `find` reports one project folder, everything else succeeds.
  stub ssh 'case "$*" in *find*) echo /home/customer/www/example.com/public_html ;; esac'
  stub scp
  stub rsync
  # SiteGround: no cron jobs yet, adding one succeeds.
  stub siteground-stub 'case "$*" in *--json*) echo "[]" ;; esac'
  export CRON_SITEGROUND=siteground-stub
  # Pin the random start offset so the schedule is deterministic: 1-59/5.
  export CRON_OFFSET=1
}
teardown() { teardown_sandbox; }

# Runs the CLI without a controlling terminal, so _confirm cannot ask.
run_cli() {
  run perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV' "$CLI" "$@" < /dev/null
}

# Runs `cron <args>` without a terminal after eval-ing <code> (an override of _confirm).
run_cron_with() {
  local code="$1"
  shift
  run perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV' \
    bash -c 'source "$1"; load_cli; eval "$2"; shift 2; cron "$@"' _ \
    "$CLI_ROOT/tests/bats/test_helper.bash" "$code" "$@" < /dev/null
}

YES='_confirm() { echo "$1 -> y"; return 0; }'
NO='_confirm() { echo "$1 -> n"; return 1; }'

@test "bare cron prints its documentation" {
  run_cli cron
  assert_output_contains "Available functions:"
  assert_output_contains "deploy - Deploy the cron job to a server"
}

@test "cron deploy --help prints the description without touching the server" {
  run_cli cron deploy --help
  assert_output_contains "deploy - Deploy the cron job to a server"
  [ -z "$(stub_calls)" ]
}

@test "cron deploy without a host asks for one and fails" {
  run_cli cron deploy
  [ "$status" -eq 1 ]
  assert_output_contains "Please provide a ssh host to deploy to."
  [ -z "$(stub_calls)" ]
}

@test "cron deploy looks up the public_html folder on the host" {
  run_cli cron deploy myhost
  [ "$status" -eq 0 ]
  assert_stub_called '^ssh myhost find /home/customer/www/\*/public_html -maxdepth 0'
}

@test "cron deploy disables WP cron in the found project folder" {
  run_cli cron deploy myhost
  [ "$status" -eq 0 ]
  assert_stub_called '^ssh myhost cd /home/customer/www/example\.com/public_html && wp config set DISABLE_WP_CRON true --raw$'
}

@test "cron deploy uploads the runner template and makes it executable" {
  run_cli cron deploy myhost
  [ "$status" -eq 0 ]
  assert_stub_called '^scp .*/templates/run_cron_jobs\.sh\.tpl myhost:/home/customer/run_cron_jobs\.sh$'
  assert_stub_called '^ssh myhost chmod \+x /home/customer/run_cron_jobs\.sh$'
  refute_stub_called '^rsync'
}

@test "cron deploy runs find, wp config, scp and chmod in that order" {
  run_cli cron deploy myhost
  [ "$status" -eq 0 ]
  [ "$(stub_calls | wc -l | tr -d ' ')" = "4" ]
  [[ "$(stub_calls | sed -n 1p)" == ssh\ myhost\ find* ]]
  [[ "$(stub_calls | sed -n 2p)" == *"wp config set"* ]]
  [[ "$(stub_calls | sed -n 3p)" == scp\ * ]]
  [[ "$(stub_calls | sed -n 4p)" == *"chmod +x"* ]]
}

@test "cron deploy prints the cronjob line to add on success" {
  run_cli cron deploy myhost
  [ "$status" -eq 0 ]
  assert_output_contains "Success!"
  assert_output_contains "1-59/5 * * * * /bin/bash /home/customer/run_cron_jobs.sh"
}

@test "cron deploy without a terminal skips the SiteGround question and prints the line" {
  run_cli cron deploy myhost
  [ "$status" -eq 0 ]
  assert_output_contains "Add this cron job to example.com through SiteGround now? [Y/n] (no terminal to ask on, skipped)"
  assert_output_contains "Add the following cronjob to the server:"
  refute_stub_called '^siteground-stub'
}

@test "cron deploy adds the cron job through SiteGround on yes" {
  run_cron_with "$YES" deploy myhost
  [ "$status" -eq 0 ]
  assert_output_contains "Add this cron job to example.com through SiteGround now? -> y"
  assert_stub_called '^siteground-stub site:cron example\.com --json$'
  assert_stub_called '^siteground-stub site:cron example\.com --add /bin/bash /home/customer/run_cron_jobs\.sh --at 1-59/5 \* \* \* \*$'
  refute_output_contains "Add the following cronjob to the server:"
}

@test "cron deploy does not touch SiteGround on no and prints the line" {
  run_cron_with "$NO" deploy myhost
  [ "$status" -eq 0 ]
  refute_stub_called '^siteground-stub'
  assert_output_contains "Add the following cronjob to the server:"
}

@test "cron deploy does not add the cron job twice" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"3-59/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; esac'
  run_cron_with "$YES" deploy myhost
  [ "$status" -eq 0 ]
  assert_output_contains "example.com already runs /bin/bash /home/customer/run_cron_jobs.sh every 5 minutes (minute 3-59/5), nothing changed."
  refute_stub_called '--add'
  refute_stub_called '--remove'
}

@test "cron deploy --every 15 skips a runner job that runs every 5 minutes by default" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"*/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; esac'
  run_cron_with "$YES" deploy myhost --every 15
  [ "$status" -eq 0 ]
  assert_output_contains "example.com already runs /bin/bash /home/customer/run_cron_jobs.sh (minute */5), nothing changed. Use --force to replace it with every 15 minutes."
  refute_stub_called '--add'
  refute_stub_called 'remove'
}

@test "cron deploy --every 15 --force replaces a runner job that runs every 5 minutes" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"*/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; esac'
  run_cron_with "$YES" deploy myhost --every 15 --force
  [ "$status" -eq 0 ]
  [[ "$(grep -n -- '--add' "$STUB_LOG" | cut -d: -f1)" -lt "$(grep -n -- '--remove' "$STUB_LOG" | cut -d: -f1)" ]]
  assert_stub_called '^siteground-stub site:cron example\.com --remove 7 --yes$'
}

@test "cron deploy falls back to the line when SiteGround cannot list the cron jobs" {
  stub siteground-stub 'exit 1'
  run_cron_with "$YES" deploy myhost
  [ "$status" -eq 0 ]
  assert_output_contains "Could not read the cron jobs of example.com."
  refute_stub_called '--add'
  assert_output_contains "1-59/5 * * * * /bin/bash /home/customer/run_cron_jobs.sh"
}

@test "cron deploy falls back to the line when adding fails" {
  stub siteground-stub 'case "$*" in *--json*) echo "[]" ;; *) exit 1 ;; esac'
  run_cron_with "$YES" deploy myhost
  [ "$status" -eq 0 ]
  assert_output_contains "Adding the cron job to example.com failed."
  assert_output_contains "Add the following cronjob to the server:"
}

@test "cron deploy stops when no project folder is found on the host" {
  stub ssh
  run_cli cron deploy myhost
  [ "$status" -eq 1 ]
  assert_output_contains "No project folder found. Exiting."
  refute_stub_called '^scp'
  refute_stub_called 'wp config'
}

@test "unknown cron subcommand is reported and fails" {
  run_cli cron install
  [ "$status" -eq 1 ]
  assert_output_contains "Unknown command: install"
  [ -z "$(stub_calls)" ]
}

@test "cron deploy defaults to every 5 minutes without a terminal" {
  run_cli cron deploy myhost
  [ "$status" -eq 0 ]
  assert_output_contains "No terminal to ask on, defaulting to every 5 minutes."
  assert_output_contains "1-59/5 * * * * /bin/bash /home/customer/run_cron_jobs.sh"
}

@test "cron deploy takes the interval from CRON_EVERY when --every is omitted" {
  export CRON_EVERY=15
  run_cron_with "$YES" deploy myhost
  [ "$status" -eq 0 ]
  assert_stub_called -- '--at 1-59/15 \* \* \* \*'
}

@test "cron deploy --every 15 adds the cron every 15 minutes from the offset" {
  run_cron_with "$YES" deploy myhost --every 15
  [ "$status" -eq 0 ]
  assert_stub_called '^siteground-stub site:cron example\.com --add /bin/bash /home/customer/run_cron_jobs\.sh --at 1-59/15 \* \* \* \*$'
}

@test "cron deploy accepts the --every=15 form" {
  run_cron_with "$YES" deploy myhost --every=15
  [ "$status" -eq 0 ]
  assert_stub_called -- '--at 1-59/15 \* \* \* \*'
}

@test "cron deploy picks a random start offset within the interval" {
  unset CRON_OFFSET
  run_cron_with "$YES" deploy myhost --every 15
  [ "$status" -eq 0 ]
  assert_stub_called '^siteground-stub site:cron example\.com --add .* --at ([1-9]|1[0-5])-59/15 \* \* \* \*$'
}

@test "cron deploy honours CRON_OFFSET" {
  export CRON_OFFSET=3
  run_cron_with "$YES" deploy myhost
  [ "$status" -eq 0 ]
  assert_stub_called -- '--at 3-59/5 \* \* \* \*'
}

@test "cron deploy rejects an out-of-range offset" {
  export CRON_OFFSET=9
  run_cli cron deploy myhost
  [ "$status" -eq 1 ]
  assert_output_contains "Offset 9 is outside 1-5."
  [ -z "$(stub_calls)" ]
}

@test "cron deploy rejects an interval other than 5 or 15" {
  run_cli cron deploy myhost --every 7
  [ "$status" -eq 1 ]
  assert_output_contains "Invalid interval '7', choose 5 or 15."
  [ -z "$(stub_calls)" ]
}

@test "cron deploy --every without a value fails" {
  run_cli cron deploy myhost --every
  [ "$status" -eq 1 ]
  assert_output_contains "--every needs a value: 5 or 15."
  [ -z "$(stub_calls)" ]
}

@test "cron deploy rejects unknown arguments" {
  run_cli cron deploy myhost --foo
  [ "$status" -eq 1 ]
  assert_output_contains "Unknown argument: --foo"
  [ -z "$(stub_calls)" ]
}

# --- cron interval -----------------------------------------------------------

RUNNER5='case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"*/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}, {\"id\": 8, \"min\": \"0\", \"cmd\": \"wp cron event run\"}]" ;; esac'

@test "cron interval without a domain fails without touching SiteGround" {
  run_cli cron interval
  [ "$status" -eq 1 ]
  assert_output_contains "Please provide the domain of the site."
  [ -z "$(stub_calls)" ]
}

@test "cron interval --every 15 --yes without --force keeps the existing runner job" {
  stub siteground-stub "$RUNNER5"
  run_cli cron interval example.com --every 15 --yes
  [ "$status" -eq 0 ]
  assert_output_contains "Use --force to replace it with every 15 minutes."
  refute_stub_called '--add'
  refute_stub_called 'remove'
}

@test "cron interval --every 15 --yes --force adds the new job first, then removes the old runner only" {
  stub siteground-stub "$RUNNER5"
  run_cli cron interval example.com --every 15 --yes --force
  [ "$status" -eq 0 ]
  assert_stub_called '^siteground-stub site:cron example\.com --add /bin/bash /home/customer/run_cron_jobs\.sh --at 1-59/15 \* \* \* \*$'
  assert_stub_called '^siteground-stub site:cron example\.com --remove 7 --yes$'
  refute_stub_called 'remove 8'
  [[ "$(grep -n -- '--add' "$STUB_LOG" | cut -d: -f1)" -lt "$(grep -n -- '--remove' "$STUB_LOG" | cut -d: -f1)" ]]
  assert_output_contains "example.com now runs /bin/bash /home/customer/run_cron_jobs.sh every 15 minutes (1-59/15 * * * *)."
  refute_stub_called '^ssh'
  refute_stub_called '^scp'
}

@test "cron interval asks first and changes nothing on no" {
  stub siteground-stub "$RUNNER5"
  run_cron_with "$NO" interval example.com --every 15 --force
  [ "$status" -eq 1 ]
  assert_output_contains "Change the cron runner of example.com to every 15 minutes (1-59/15 * * * *)? -> n"
  refute_stub_called '--add'
  refute_stub_called '--remove'
}

@test "cron interval without a terminal and without --yes changes nothing" {
  stub siteground-stub "$RUNNER5"
  run_cli cron interval example.com --every 15 --force
  [ "$status" -eq 1 ]
  refute_stub_called '--add'
  refute_stub_called '--remove'
}

@test "cron interval leaves a runner already at the interval alone" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"4-59/15\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; esac'
  run_cli cron interval example.com --every 15 --yes
  [ "$status" -eq 0 ]
  assert_output_contains "already runs /bin/bash /home/customer/run_cron_jobs.sh every 15 minutes (minute 4-59/15), nothing changed."
  refute_stub_called '--add'
  refute_stub_called '--remove'
}

@test "cron interval fails when the site has no runner job" {
  stub siteground-stub 'case "$*" in *--json*) echo "[]" ;; esac'
  run_cli cron interval example.com --every 15 --yes
  [ "$status" -eq 1 ]
  assert_output_contains "example.com has no /bin/bash /home/customer/run_cron_jobs.sh cron job."
  refute_stub_called '--add'
}

@test "cron interval keeps the old job when adding the new one fails" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"*/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; *--add*) exit 1 ;; esac'
  run_cli cron interval example.com --every 15 --yes --force
  [ "$status" -eq 1 ]
  assert_output_contains "Adding the new cron job to example.com failed, the old one is unchanged."
  refute_stub_called '--remove'
}

@test "cron interval removes duplicate runner jobs but keeps one at the new schedule" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"*/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}, {\"id\": 9, \"min\": \"1-59/15\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; esac'
  run_cli cron interval example.com --every 15 --yes --force
  [ "$status" -eq 0 ]
  assert_stub_called -- '--remove 7 --yes$'
  refute_stub_called 'remove 9'
}

@test "cron interval rejects an invalid domain" {
  run_cli cron interval 'exa mple' --every 15 --yes
  [ "$status" -eq 1 ]
  refute_stub_called '^siteground-stub'
}

@test "cron interval --every 5 without --force keeps a */5 runner job" {
  stub siteground-stub "$RUNNER5"
  run_cli cron interval example.com --every 5 --yes
  [ "$status" -eq 0 ]
  assert_output_contains "(minute */5), nothing changed. Use --force to replace it with every 5 minutes."
  refute_stub_called '--add'
  refute_stub_called 'remove'
}

@test "cron interval --every 5 --force spreads a */5 runner job to its own start minute" {
  export CRON_OFFSET=3
  stub siteground-stub "$RUNNER5"
  run_cli cron interval example.com --every 5 --yes --force
  [ "$status" -eq 0 ]
  assert_stub_called '^siteground-stub site:cron example\.com --add /bin/bash /home/customer/run_cron_jobs\.sh --at 3-59/5 \* \* \* \*$'
  assert_stub_called '^siteground-stub site:cron example\.com --remove 7 --yes$'
  refute_stub_called 'remove 8'
}

@test "cron interval --force leaves a runner job that already has its own start minute" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 7, \"min\": \"2-59/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; esac'
  run_cli cron interval example.com --every 5 --yes --force
  [ "$status" -eq 0 ]
  assert_output_contains "already runs /bin/bash /home/customer/run_cron_jobs.sh every 5 minutes (minute 2-59/5), nothing changed."
  refute_stub_called '--add'
  refute_stub_called 'remove'
}

@test "cron interval --force removes old runner jobs from the highest id down" {
  stub siteground-stub 'case "$*" in *--json*) echo "[{\"id\": 2, \"min\": \"*/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}, {\"id\": 3, \"min\": \"0\", \"cmd\": \"wp cron event run\"}, {\"id\": 5, \"min\": \"*/5\", \"cmd\": \"/bin/bash /home/customer/run_cron_jobs.sh\"}]" ;; esac'
  run_cli cron interval example.com --every 15 --yes --force
  [ "$status" -eq 0 ]
  [ "$(grep -o -- '--remove [0-9]*' "$STUB_LOG" | tr '\n' ' ')" = "--remove 5 --remove 2 " ]
  refute_stub_called 'remove 3'
}
