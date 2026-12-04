#!/usr/bin/env bats
# inc/tools.sh: `tools compile` picks the bundled engine binary for this
# machine, passes the arguments on and falls back to the old engine (1.x)
# only when the new engine cannot start.

load test_helper
setup()    { setup_sandbox; }
teardown() { teardown_sandbox; }

# stub_uname <os> <arch>: `uname -s` prints <os>, `uname -m` prints <arch>.
stub_uname() {
  stub uname "case \"\$1\" in -m) echo '$2' ;; *) echo '$1' ;; esac"
}

# A fake engine that records its arguments and exits with $1 (default 0).
make_engine() {
  local path="$1" code="${2:-0}"
  mkdir -p "$(dirname "$path")"
  {
    echo '#!/usr/bin/env bash'
    echo "printf '%s\\n' \"engine \$*\" >> \"\$STUB_LOG\""
    echo "exit $code"
  } > "$path"
  chmod +x "$path"
}

@test "bare tools prints its documentation" {
  run_cli tools
  [ "$status" -eq 0 ]
  assert_output_contains "compile - Runs the starter kit engine"
}

@test "tools compile --help prints the description and does not run the engine" {
  make_engine "$TEST_TMP/l4"
  L4_BIN="$TEST_TMP/l4" run_cli tools compile --help
  [ "$status" -eq 0 ]
  assert_output_contains "compile - Runs the starter kit engine"
  refute_stub_called "^engine"
}

@test "Apple Silicon gets the arm64 binary" {
  stub_uname Darwin arm64
  run_cli tools _engine_bin
  [ "$status" -eq 0 ]
  [ "$(plain_output)" = "$CLI_ROOT/bin/l4-darwin-arm64" ]
}

@test "Intel Mac gets the x64 binary" {
  stub_uname Darwin x86_64
  run_cli tools _engine_bin
  [ "$status" -eq 0 ]
  [ "$(plain_output)" = "$CLI_ROOT/bin/l4-darwin-x64" ]
}

@test "Linux x86_64 gets the linux x64 binary" {
  stub_uname Linux x86_64
  run_cli tools _engine_bin
  [ "$status" -eq 0 ]
  [ "$(plain_output)" = "$CLI_ROOT/bin/l4-linux-x64" ]
}

@test "Linux aarch64 gets the linux arm64 binary" {
  stub_uname Linux aarch64
  run_cli tools _engine_bin
  [ "$status" -eq 0 ]
  [ "$(plain_output)" = "$CLI_ROOT/bin/l4-linux-arm64" ]
}

@test "an unknown OS has no bundled binary" {
  stub_uname FreeBSD x86_64
  run_cli tools _engine_bin
  [ "$status" -ne 0 ]
}

@test "an unknown architecture has no bundled binary" {
  stub_uname Linux riscv64
  run_cli tools _engine_bin
  [ "$status" -ne 0 ]
}

@test "compile passes the arguments on and drops --color" {
  make_engine "$TEST_TMP/l4"
  L4_BIN="$TEST_TMP/l4" run_cli tools compile build --prod --color
  [ "$status" -eq 0 ]
  assert_stub_called "^engine build --prod$"
}

@test "compile without arguments starts the engine without arguments (dev)" {
  make_engine "$TEST_TMP/l4"
  L4_BIN="$TEST_TMP/l4" run_cli tools compile
  [ "$status" -eq 0 ]
  assert_stub_called "^engine $"
}

@test "a failing build keeps its exit code and does not start the old engine" {
  make_engine "$TEST_TMP/l4" 1
  make_engine "$TEST_TMP/node_modules/.bin/l4"
  L4_BIN="$TEST_TMP/l4" run_cli tools compile build --prod
  [ "$status" -eq 1 ]
  [ "$(stub_calls | grep -c '^engine')" -eq 1 ]
}

@test "an L4_BIN that is not executable fails without a fallback" {
  make_engine "$TEST_TMP/node_modules/.bin/l4"
  L4_BIN="$TEST_TMP/missing" run_cli tools compile
  [ "$status" -eq 1 ]
  assert_output_contains "L4_BIN is not an executable file"
  refute_stub_called "^engine"
}

@test "without a binary for this machine compile falls back to the old engine" {
  stub_uname FreeBSD x86_64
  make_engine "$TEST_TMP/node_modules/.bin/l4"
  run_cli tools compile build --prod
  [ "$status" -eq 0 ]
  assert_output_contains "falling back to the old engine"
  assert_stub_called "^engine build --prod$"
}

@test "the old engine finds the theme's node_modules/.bin (gulp) on the PATH" {
  stub_uname FreeBSD x86_64
  make_project "THEME_FOLDER_NAME=demo"
  unset L4_BIN
  mkdir -p "$THEME/node_modules/.bin"
  {
    echo '#!/usr/bin/env bash'
    echo 'command -v gulp >/dev/null || { echo "gulp: command not found"; exit 127; }'
    echo 'gulp "$@"'
  } > "$THEME/node_modules/.bin/l4"
  chmod +x "$THEME/node_modules/.bin/l4"
  make_engine "$THEME/node_modules/.bin/gulp"
  cd "$TEST_TMP/project"
  run_cli tools compile build --prod
  [ "$status" -eq 0 ]
  refute_output_contains "gulp: command not found"
  assert_stub_called "^engine build --prod$"
}

@test "without a binary and without the old engine compile fails" {
  stub_uname FreeBSD x86_64
  run_cli tools compile
  [ "$status" -eq 1 ]
  assert_output_contains "The old engine is not installed either"
}

# A fake engine that records where it runs and which .env values it got.
make_env_engine() {
  mkdir -p "$(dirname "$1")"
  {
    echo '#!/usr/bin/env bash'
    echo "printf '%s\\n' \"engine \$* | \$PWD | \$DEV_HOST | \$BROWSERSYNC_PORT\" >> \"\$STUB_LOG\""
  } > "$1"
  chmod +x "$1"
}

# A project root with a .env and the theme folder wp-content/themes/demo.
make_project() {
  mkdir -p "$TEST_TMP/project/wp-content/themes/demo"
  printf '%s\n' "$@" > "$TEST_TMP/project/.env"
  make_env_engine "$TEST_TMP/l4"
  export L4_BIN="$TEST_TMP/l4"
  THEME="$TEST_TMP/project/wp-content/themes/demo"
}

@test "from the project root compile runs in the theme folder with the .env values" {
  make_project "THEME_FOLDER_NAME=demo" "DEV_HOST=http://localhost" "BROWSERSYNC_PORT=3000"
  cd "$TEST_TMP/project"
  run_cli tools compile
  [ "$status" -eq 0 ]
  assert_stub_called "^engine  \| $THEME \| http://localhost \| 3000$"
}

@test "from the theme folder compile finds the project .env" {
  make_project "THEME_FOLDER_NAME=demo" "DEV_HOST=http://localhost"
  cd "$TEST_TMP/project/wp-content/themes/demo"
  run_cli tools compile build --prod
  [ "$status" -eq 0 ]
  assert_stub_called "^engine build --prod \| $THEME \| http://localhost \| $"
}

@test "DEV_THEME_PATH wins over THEME_FOLDER_NAME" {
  make_project "THEME_FOLDER_NAME=other" "DEV_THEME_PATH=/wp-content/themes/demo"
  cd "$TEST_TMP/project"
  run_cli tools compile
  [ "$status" -eq 0 ]
  assert_stub_called "\| $THEME \|"
}

@test "a value set in the shell wins over the .env and quotes are stripped" {
  make_project "THEME_FOLDER_NAME=demo" "DEV_HOST=\"http://localhost\"" "BROWSERSYNC_PORT='3000'"
  cd "$TEST_TMP/project"
  BROWSERSYNC_PORT=4000 run_cli tools compile
  [ "$status" -eq 0 ]
  assert_stub_called "\| http://localhost \| 4000$"
}

@test "a missing theme folder fails before the engine starts" {
  make_project "THEME_FOLDER_NAME=missing"
  cd "$TEST_TMP/project"
  run_cli tools compile
  [ "$status" -eq 1 ]
  assert_output_contains "Theme folder not found"
  refute_stub_called "^engine"
}

@test "the bundled binary runs on this machine" {
  run_cli tools compile --version
  [ "$status" -eq 0 ]
  assert_output_contains "l4 "
}
