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

@test "Linux has no bundled binary" {
  stub_uname Linux x86_64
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
  stub_uname Linux x86_64
  make_engine "$TEST_TMP/node_modules/.bin/l4"
  run_cli tools compile build --prod
  [ "$status" -eq 0 ]
  assert_output_contains "falling back to the old engine"
  assert_stub_called "^engine build --prod$"
}

@test "without a binary and without the old engine compile fails" {
  stub_uname Linux x86_64
  run_cli tools compile
  [ "$status" -eq 1 ]
  assert_output_contains "The old engine is not installed either"
}

@test "the bundled binary runs on this Mac" {
  [ "$(uname -s)" = "Darwin" ] || skip "macOS only"
  run_cli tools compile --version
  [ "$status" -eq 0 ]
  assert_output_contains "l4 "
}
