#!/bin/bash

tools() (

  # Local filename to echo the documentation.
  local filename="tools.sh"

  # Runs the command.
  function main() {
    _dispatch "$filename" "$@"
  }

  # Prints the path of the bundled engine binary for this machine, or fails
  # when there is none for this OS or architecture (only macOS for now).
  function _engine_bin() {
    [ "$(uname -s)" = "Darwin" ] || return 1
    local arch
    case "$(uname -m)" in
      arm64|aarch64) arch="arm64" ;;
      x86_64) arch="x64" ;;
      *) return 1 ;;
    esac
    local bin="$__dir/bin/l4-darwin-$arch"
    [ -x "$bin" ] || return 1
    echo "$bin"
  }

  # @function compile
  # @description Runs the starter kit engine (l4) in the theme folder: dev (default) or build --prod.
  function compile() {
    # `--color` comes from old gulp scripts; the Rust engine does not know it.
    local args=() arg
    for arg in "$@"; do
      [ "$arg" = "--color" ] || args+=("$arg")
    done

    # An explicit L4_BIN must work: no silent fallback when it is wrong.
    if [ -n "${L4_BIN:-}" ]; then
      if [ ! -x "$L4_BIN" ]; then
        echo -e "${__red}✗${__reset} L4_BIN is not an executable file: $L4_BIN" >&2
        exit 1
      fi
      exec "$L4_BIN" ${args[@]+"${args[@]}"}
    fi

    local bin
    if bin="$(_engine_bin)"; then
      # Once the engine runs, its exit code is final: a failed build does not
      # fall back to the old engine.
      exec "$bin" ${args[@]+"${args[@]}"}
    fi

    # The engine cannot start here: fall back to the old engine (1.x) of the theme.
    local legacy="./node_modules/.bin/l4"
    echo -e "${__blue}ℹ${__reset} No starter kit engine for this machine ($(uname -s) $(uname -m)), falling back to the old engine (1.x)." >&2
    if [ -x "$legacy" ]; then
      exec "$legacy" ${args[@]+"${args[@]}"}
    fi
    echo -e "${__red}✗${__reset} The old engine is not installed either ($legacy). Run npm install in the theme folder." >&2
    exit 1
  }

  main "$@"
)
