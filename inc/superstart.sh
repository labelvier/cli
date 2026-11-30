#!/bin/bash

superstart() (

  # Superstart is a Node CLI in node/superstart: it reads the project's .starterkit.yml and runs
  # doctor, env, dependencies, infra, data, post and run. Override the code location with
  # SUPERSTART_CLI_DIR, e.g. a checkout you are working on.
  local superstart_dir="${SUPERSTART_CLI_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../node/superstart" && pwd)}"

  # Runs the command. Everything is forwarded to the Node CLI. Unlike most commands, a bare
  # `labelvier superstart` runs all steps: that is the one command after `git clone`.
  # `labelvier superstart --help` prints the Node CLI's help.
  function main() {
    _prepare_node_cli "Superstart" "$superstart_dir" SUPERSTART_CLI_DIR || exit 1

    # The CLI itself runs on the node that passed the check above; npm and the dev server it
    # starts get the project's Node version from .nvmrc when nvm has it.
    local node_bin
    node_bin="$(command -v node)"
    _use_project_node

    "$node_bin" "$superstart_dir/src/cli.js" "$@"
  }

  # Switch PATH to the Node version in the .nvmrc next to the nearest .starterkit.yml.
  # A version nvm does not have is left alone: the doctor step reports it with the fix.
  function _use_project_node() {
    local dir="$PWD"
    while [ "$dir" != "/" ] && [ ! -f "$dir/.starterkit.yml" ]; do
      dir="$(dirname "$dir")"
    done
    [ -f "$dir/.starterkit.yml" ] && [ -f "$dir/.nvmrc" ] || return 0
    _load_nvm || return 0
    nvm use --silent "$(tr -d '[:space:]' < "$dir/.nvmrc")" >/dev/null 2>&1 || true
  }

  main "$@"
)
