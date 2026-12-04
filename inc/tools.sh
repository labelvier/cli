#!/bin/bash

tools() (

  # Local filename to echo the documentation.
  local filename="tools.sh"

  # Runs the command.
  function main() {
    _dispatch "$filename" "$@"
  }

  # Prints the path of the bundled engine binary for this machine, or fails
  # when there is none for this OS or architecture (macOS and Linux, WSL2
  # included; the Linux binaries are static, so they run on any distribution).
  function _engine_bin() {
    local os arch
    case "$(uname -s)" in
      Darwin) os="darwin" ;;
      Linux) os="linux" ;;
      *) return 1 ;;
    esac
    case "$(uname -m)" in
      arm64|aarch64) arch="arm64" ;;
      x86_64|amd64) arch="x64" ;;
      *) return 1 ;;
    esac
    local bin="$__dir/bin/l4-$os-$arch"
    [ -x "$bin" ] || return 1
    echo "$bin"
  }

  # Prints the project root: the first directory from the current one upwards
  # with a .env that names the theme (THEME_FOLDER_NAME or DEV_THEME_PATH).
  function _project_root() {
    local dir="$PWD"
    while [ -n "$dir" ] && [ "$dir" != "/" ]; do
      if [ -f "$dir/.env" ] && grep -qE '^(THEME_FOLDER_NAME|DEV_THEME_PATH)=' "$dir/.env"; then
        echo "$dir"
        return 0
      fi
      dir="$(dirname "$dir")"
    done
    return 1
  }

  # Exports every KEY=value from the given .env that is not set yet, without
  # eval or source: the shell keeps precedence, quotes around values go.
  function _load_env() {
    local line key value
    while IFS= read -r line || [ -n "$line" ]; do
      line="${line%$'\r'}"
      case "$line" in ''|'#'*) continue ;; esac
      line="${line#export }"
      key="${line%%=*}"
      [ "$key" = "$line" ] && continue
      [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
      [ -n "${!key+x}" ] && continue
      value="${line#*=}"
      case "$value" in
        \"*\") value="${value#\"}"; value="${value%\"}" ;;
        \'*\') value="${value#\'}"; value="${value%\'}" ;;
      esac
      export "$key=$value"
    done < "$1"
  }

  # Prints the theme folder of the project root: DEV_THEME_PATH, otherwise
  # wp-content/themes/THEME_FOLDER_NAME.
  function _theme_dir() {
    local root="$1"
    if [ -n "${DEV_THEME_PATH:-}" ]; then
      echo "$root/${DEV_THEME_PATH#/}"
    elif [ -n "${THEME_FOLDER_NAME:-}" ]; then
      echo "$root/wp-content/themes/$THEME_FOLDER_NAME"
    else
      return 1
    fi
  }

  # @function compile
  # @description Runs the starter kit engine (l4) for the project .env theme, from the root or theme folder: dev (default) or build --prod.
  function compile() {
    # `--color` comes from old gulp scripts; the Rust engine does not know it.
    local args=() arg
    for arg in "$@"; do
      [ "$arg" = "--color" ] || args+=("$arg")
    done

    # Works from the project root and from the theme folder: read the project
    # .env and run the engine in the theme folder. Without a project .env the
    # current folder is the theme, as before.
    local root theme
    if root="$(_project_root)"; then
      _load_env "$root/.env"
      if ! theme="$(_theme_dir "$root")" || [ ! -d "$theme" ]; then
        echo -e "${__red}✗${__reset} Theme folder not found: ${theme:-set DEV_THEME_PATH or THEME_FOLDER_NAME in $root/.env}" >&2
        exit 1
      fi
      cd "$theme" || exit 1
    fi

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
      # The old engine calls `gulp` from the PATH, like `npm run` in the theme
      # would provide it; from the project root or a shell it is not there.
      export PATH="$PWD/node_modules/.bin:$PATH"
      exec "$legacy" ${args[@]+"${args[@]}"}
    fi
    echo -e "${__red}✗${__reset} The old engine is not installed either ($legacy). Run npm install in the theme folder." >&2
    exit 1
  }

  main "$@"
)
