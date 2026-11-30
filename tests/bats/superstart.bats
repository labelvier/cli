#!/usr/bin/env bats
# inc/superstart.sh: the bash wrapper around the Node CLI in node/superstart.
# node and npm are stubs; SUPERSTART_CLI_DIR points at a fake checkout in the sandbox.

load test_helper

setup() {
  setup_sandbox
  SS_DIR="$TEST_TMP/superstart"
  export SUPERSTART_CLI_DIR="$SS_DIR"
  mkdir -p "$SS_DIR/src" "$SS_DIR/node_modules"
  echo '{"name":"superstart"}' > "$SS_DIR/package.json"
  echo '{}' > "$SS_DIR/package-lock.json"
  touch "$SS_DIR/node_modules/.package-lock.json"
  : > "$SS_DIR/src/cli.js"

  # node: passes the version check, and the CLI itself echoes its arguments.
  stub node 'case "$1" in
  --version) echo "v22.0.0" ;;
  -e) exit 0 ;;
  *) echo "node $*" ;;
esac'
  stub npm 'exit 0'
}
teardown() { teardown_sandbox; }

@test "is listed as a top-level command" {
  run_cli
  assert_output_contains "superstart"
}

@test "a bare call runs the Node CLI without arguments: all steps" {
  run_cli superstart
  [ "$status" -eq 0 ]
  assert_stub_called "cli\.js$"
}

@test "subcommands, flags and --help are forwarded unchanged" {
  run_cli superstart doctor
  assert_stub_called 'cli\.js doctor$'
  run_cli superstart init --type laravel
  assert_stub_called 'cli\.js init --type laravel$'
  run_cli superstart --no-run
  assert_stub_called 'cli\.js --no-run$'
  run_cli superstart --help
  assert_stub_called 'cli\.js --help$'
}

@test "fails when the Node CLI is not at SUPERSTART_CLI_DIR" {
  rm "$SS_DIR/package.json"
  run_cli superstart
  [ "$status" -eq 1 ]
  assert_output_contains "Superstart CLI not found in $SS_DIR. Check SUPERSTART_CLI_DIR."
  refute_stub_called 'cli\.js'
}

@test "a project .nvmrc that nvm cannot switch to does not stop the CLI (doctor reports it)" {
  printf 'name: a\ntype: angular\n' > .starterkit.yml
  echo "v99" > .nvmrc
  mkdir -p sub && cd sub
  run_cli superstart doctor
  [ "$status" -eq 0 ]
  assert_stub_called 'cli\.js doctor$'
}
