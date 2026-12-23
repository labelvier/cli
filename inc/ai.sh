#!/bin/bash

ai() (

  # Local filename to echo the documentation.
  local filename="ai.sh"
  # get the current directory name of this file
  local current_dir=$(dirname "${BASH_SOURCE[0]}")

  # Everything Claude Code setup touches lives inside its config dir.
  local claude_dir="$HOME/.claude"
  local hooks_dir="$claude_dir/hooks"
  local hook_path="$hooks_dir/basecamp-toon.sh"
  local settings_file="$claude_dir/settings.json"
  local hook_template="$current_dir/../templates/basecamp-toon.sh.tpl"

  # Global Claude Code config files rolled out to every Label Vier dev.
  local labelvier_dir="$claude_dir/labelvier"
  local claude_tpl_dir="$current_dir/../templates/claude"

  # Claude Code skill for the Timesheet API, shipped as a template dir and
  # copied to ~/.claude/skills/timesheet (the skill needs its browser/ deps).
  local skill_dir="$claude_dir/skills/timesheet"
  local skill_tpl_dir="$claude_tpl_dir/skills/timesheet"

  # Claude Code skill for the Label Vier Dashboard API: a single SKILL.md, no deps.
  local dashboard_skill_dir="$claude_dir/skills/label-vier-dashboard-api"
  local dashboard_skill_tpl="$claude_tpl_dir/skills/label-vier-dashboard-api/SKILL.md.tpl"

  # Claude Code skill for Google Tag Manager / GA4 (read-only): SKILL.md,
  # requirements and Python scripts, plus a venv created at install time.
  local gtm_skill_dir="$claude_dir/skills/gtm"
  local gtm_skill_tpl_dir="$claude_tpl_dir/skills/gtm"
  local gtm_key_file="$HOME/.config/labelvier/lv-reporting.json"
  # Display form with ~. Via a variable: a literal ~ in ${var/#pat/~} is
  # tilde-expanded again by bash 4+/5 (Linux), but not by bash 3.2 (macOS).
  local __tilde='~'
  local gtm_key_shown="${gtm_key_file/#$HOME/$__tilde}"

  # Every template carries a "labelvier-ai-version: <n>" stamp. install/check
  # compare it with the installed copy, so outdated files get noticed and
  # refreshed. Bump the stamp in a template whenever its content changes.
  # The managed block in CLAUDE.md has its own version (bump it when the list
  # of @labelvier/... refs changes).
  local claude_md="$claude_dir/CLAUDE.md"
  local snippet_version="3"
  local snippet_start="<!-- labelvier-ai:start version=$snippet_version -->"
  local snippet_end="<!-- labelvier-ai:end -->"
  local snippet_refs="@labelvier/GLOBAL.md @labelvier/CLI.md @labelvier/WORDPRESS.md @labelvier/ANGULAR.md @labelvier/BACKEND.md"

  # Mistral Vibe reads one global instruction file, $VIBE_HOME/AGENTS.md
  # (default ~/.vibe/AGENTS.md), and has no @import. So the same templates are
  # inlined into a managed block in that file instead of referenced. The block
  # version is vibe_layout_version plus the stamps of the inlined templates,
  # so bumping a template stamp is enough to roll it out. Bump
  # vibe_layout_version when the list or the block layout changes.
  # LARAVEL.md stays a separate file, read on demand like with Claude Code.
  local vibe_dir="${VIBE_HOME:-$HOME/.vibe}"
  local vibe_agents_md="$vibe_dir/AGENTS.md"
  local vibe_labelvier_dir="$vibe_dir/labelvier"
  local vibe_layout_version="2"
  local vibe_inline="GLOBAL CLI WORDPRESS ANGULAR BACKEND"
  # Vibe does not auto-activate skills, so caveman gets an always-on block in
  # AGENTS.md, fenced with caveman's own markers (as its opencode installer
  # does). The block holds the full ruleset from the installed caveman
  # SKILL.md (what Claude Code gets injected), not the short activation rule:
  # without its clarity rules Vibe fakes broken grammar. Built from the
  # installed skill, so it follows caveman updates; compared by content.
  local vibe_caveman_skill="$vibe_dir/skills/caveman/SKILL.md"
  local vibe_caveman_start_re='^<!-- caveman-begin -->[[:space:]]*$'
  local vibe_caveman_end_re='^<!-- caveman-end -->[[:space:]]*$'

  # Where the Basecamp CLI keeps its OAuth credentials and its cache.
  local basecamp_config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/basecamp"
  local basecamp_cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/basecamp"

  # Runs the command.
  function main() {
    _dispatch "$filename" "$@"
  }

  # ---------------------------------------------------------------------------
  # Helpers
  # ---------------------------------------------------------------------------

  # jq is used to merge into settings.json without clobbering existing settings.
  # NOTE: `type -P` searches PATH only — `command -v` would also match the shell
  # functions defined in this file.
  function _require_jq() {
    if type -P jq >/dev/null 2>&1; then
      return 0
    fi

    echo -e "${__red}jq is not installed.${__reset} It is needed to edit $settings_file safely."
    if ! _require_brew; then
      echo -e "Install jq yourself: ${__blue}https://jqlang.github.io/jq/download/${__reset}"
      exit 1
    fi

    local answer
    read -p "Install it now with 'brew install jq'? [y/N] " answer
    case "$answer" in
      [yY]*) brew install jq ;;
      *) echo "Aborted."; exit 1 ;;
    esac

    if ! type -P jq >/dev/null 2>&1; then
      echo -e "${__red}jq is still not on your PATH after installing.${__reset} Open a new shell and try again."
      exit 1
    fi
  }

  # The hook pipes basecamp output through the `toon` binary from @toon-format/cli.
  function _require_toon() {
    if type -P toon >/dev/null 2>&1; then
      return 0
    fi

    echo -e "${__red}The 'toon' command is not installed.${__reset} The hook needs it to convert JSON to TOON."
    if ! _require_npm; then
      echo -e "npm was not found either. Run 'labelvier setup tools', then: ${__blue}npm i -g @toon-format/cli${__reset}"
      exit 1
    fi

    local answer
    read -p "Install it now with 'npm i -g @toon-format/cli'? [y/N] " answer
    case "$answer" in
      [yY]*) npm i -g @toon-format/cli ;;
      *) echo "Aborted."; exit 1 ;;
    esac

    if ! type -P toon >/dev/null 2>&1; then
      echo -e "${__red}'toon' is still not on your PATH after installing.${__reset} Open a new shell and try again."
      exit 1
    fi
  }

  # rtk is a general Claude Code token-saving proxy, not tied to the hook —
  # every Label Vier dev should have it regardless of --skip-hook.
  function _require_rtk() {
    if ! type -P rtk >/dev/null 2>&1; then
      echo -e "${__red}rtk is not installed.${__reset} It proxies commands (ls, git, ...) to cut Claude Code token usage."
      if ! _require_brew; then
        echo -e "Install rtk yourself: ${__blue}https://www.rtk-ai.app/${__reset}"
        exit 1
      fi

      local answer
      read -p "Install it now with 'brew install rtk'? [y/N] " answer
      case "$answer" in
        [yY]*) brew install rtk ;;
        *) echo "Aborted."; exit 1 ;;
      esac

      if ! type -P rtk >/dev/null 2>&1; then
        echo -e "${__red}rtk is still not on your PATH after installing.${__reset} Open a new shell and try again."
        exit 1
      fi
    fi

    # The binary alone does nothing — `rtk init -g` is what actually wires it
    # up: writes ~/.claude/RTK.md, patches the Claude Code hook into
    # settings.json, and appends the @RTK.md import to CLAUDE.md. Idempotent,
    # so safe to re-run every time install runs.
    if rtk init -g --auto-patch; then
      echo -e "${__green}✓${__reset} rtk wired into Claude Code (RTK.md, hook, CLAUDE.md import)"
    else
      echo -e "${__red}rtk init -g failed.${__reset} Run it yourself: ${__blue}rtk init -g${__reset}"
    fi
  }

  # fa is the Font Awesome CLI (icons and kits from the terminal, e.g. into
  # Sketch). Skips when already installed, so safe to re-run every time.
  function _require_fa() {
    if type -P fa >/dev/null 2>&1; then
      echo -e "${__green}✓${__reset} fa (Font Awesome CLI)"
      return 0
    fi

    echo -e "${__red}fa is not installed.${__reset} It fetches Font Awesome icons and kits from the terminal."
    local answer
    read -p "Install it now with the official Font Awesome installer? [y/N] " answer
    case "$answer" in
      [yY]*) curl --proto '=https' --tlsv1.2 -fsSL https://fontawesome.com/fa-cli/install.sh | bash ;;
      *) echo "Skipped fa."; return 0 ;;
    esac

    if ! type -P fa >/dev/null 2>&1; then
      echo -e "${__red}fa is still not on your PATH after installing.${__reset} Open a new shell and try again."
      exit 1
    fi
    echo -e "Next: run ${__blue}fa login${__reset} to sign in to your fontawesome.com account."
  }

  # claude itself (the Claude Code CLI) is needed to manage plugins like caveman.
  function _require_claude_cli() {
    if type -P claude >/dev/null 2>&1; then
      return 0
    fi

    echo -e "${__red}The 'claude' command is not installed.${__reset} It is needed to install the caveman plugin."
    if ! _require_brew; then
      echo -e "Install Claude Code yourself: ${__blue}https://claude.com/product/claude-code${__reset}"
      exit 1
    fi

    local answer
    read -p "Install it now with 'brew install --cask claude-code'? [y/N] " answer
    case "$answer" in
      [yY]*) brew install --cask claude-code ;;
      *) echo "Aborted."; exit 1 ;;
    esac

    if ! type -P claude >/dev/null 2>&1; then
      echo -e "${__red}'claude' is still not on your PATH after installing.${__reset} Open a new shell and try again."
      exit 1
    fi
  }

  # Runs the claude CLI with stdin from /dev/null. With the terminal on stdin
  # it (Bun) leaves the tty in non-canonical mode, after which every `read`
  # returns empty at once: prompts get skipped and pasted tokens are lost.
  function _claude_cli() {
    command claude "$@" < /dev/null
  }

  # True (0) if the caveman plugin is installed and enabled.
  function _caveman_installed() {
    type -P claude >/dev/null 2>&1 || return 1
    type -P jq >/dev/null 2>&1 || return 1
    _claude_cli plugin list --json 2>/dev/null | jq -e '.[] | select(.id == "caveman@caveman" and .enabled == true)' >/dev/null 2>&1
  }

  # Installs the caveman Claude Code plugin (github.com/JuliusBrussee/caveman) —
  # ultra-compressed communication mode. Safe to re-run: skips when already installed.
  function _install_caveman() {
    _require_claude_cli
    _require_jq

    if _caveman_installed; then
      echo -e "${__green}✓${__reset} caveman plugin already installed"
      return 0
    fi

    _claude_cli plugin marketplace add JuliusBrussee/caveman
    _claude_cli plugin install caveman@caveman -y -s user

    if _caveman_installed; then
      echo -e "${__green}Installed${__reset} caveman plugin"
    else
      echo -e "${__red}Failed to install the caveman plugin.${__reset} Run it yourself: ${__blue}claude plugin marketplace add JuliusBrussee/caveman && claude plugin install caveman@caveman${__reset}"
    fi
  }

  # Removes the caveman plugin and its marketplace registration.
  function _remove_caveman() {
    if ! type -P claude >/dev/null 2>&1; then
      echo "Skipping caveman plugin removal: 'claude' is not installed."
      return 0
    fi

    if _caveman_installed; then
      _claude_cli plugin uninstall caveman@caveman -y
      echo -e "${__green}Removed${__reset} caveman plugin"
    fi

    _claude_cli plugin marketplace remove caveman >/dev/null 2>&1 \
      && echo -e "${__green}Removed${__reset} the caveman marketplace"
  }

  # Make sure settings.json exists and holds valid JSON, then back it up.
  function _prepare_settings_file() {
    mkdir -p "$claude_dir"
    if [ ! -f "$settings_file" ]; then
      echo "{}" > "$settings_file"
      echo -e "Created ${__blue}$settings_file${__reset}"
    fi

    if ! jq empty "$settings_file" >/dev/null 2>&1; then
      echo -e "${__red}$settings_file is not valid JSON.${__reset} Fix it first — a broken settings file disables all your Claude Code settings."
      exit 1
    fi

    cp "$settings_file" "$settings_file.bak"
  }

  # Write the jq result over settings.json, but only when it parsed correctly.
  function _write_settings() {
    local tmp_file="$1"
    if [ ! -s "$tmp_file" ] || ! jq empty "$tmp_file" >/dev/null 2>&1; then
      echo -e "${__red}Failed to update $settings_file.${__reset} The original is untouched (backup: $settings_file.bak)."
      rm -f "$tmp_file"
      exit 1
    fi
    mv "$tmp_file" "$settings_file"
  }

  # Version stamp of a file ("labelvier-ai-version: <n>"). Empty when the file
  # is missing or has no stamp (installed before versions existed).
  function _file_version() {
    [ -f "$1" ] || return 0
    sed -n 's/.*labelvier-ai-version: *\([0-9][0-9.]*\).*/\1/p' "$1" | head -n 1
  }

  # Version of the managed block in CLAUDE.md. Empty when there is none.
  function _snippet_version() {
    [ -f "$claude_md" ] || return 0
    sed -n 's/^<!-- labelvier-ai:start version=\([0-9][0-9.]*\) -->$/\1/p' "$claude_md" | head -n 1
  }

  # Prints "ok", "outdated" or "missing" for a target/template pair.
  function _file_status() {
    local target="$1" template="$2"
    [ -f "$target" ] || { echo missing; return; }
    [ "$(_file_version "$target")" = "$(_file_version "$template")" ] && echo ok || echo outdated
  }

  # List of "target file:template file" pairs the config-file part of
  # check/install works through. Plain array instead of an associative one —
  # this repo targets bash 3.2 (macOS default).
  function _claude_files() {
    echo "$labelvier_dir/GLOBAL.md:$claude_tpl_dir/labelvier/GLOBAL.md.tpl"
    echo "$labelvier_dir/CLI.md:$claude_tpl_dir/labelvier/CLI.md.tpl"
    echo "$labelvier_dir/WORDPRESS.md:$claude_tpl_dir/labelvier/WORDPRESS.md.tpl"
    echo "$labelvier_dir/ANGULAR.md:$claude_tpl_dir/labelvier/ANGULAR.md.tpl"
    echo "$labelvier_dir/BACKEND.md:$claude_tpl_dir/labelvier/BACKEND.md.tpl"
    echo "$labelvier_dir/LARAVEL.md:$claude_tpl_dir/labelvier/LARAVEL.md.tpl"
  }

  # "target file:template file" pairs of the timesheet skill. Kept separate
  # from _claude_files: these live in ~/.claude/skills, not ~/.claude/labelvier,
  # and are executable/need npm install afterwards.
  function _skill_files() {
    echo "$skill_dir/SKILL.md:$skill_tpl_dir/SKILL.md.tpl"
    echo "$skill_dir/scripts/timesheet.sh:$skill_tpl_dir/scripts/timesheet.sh.tpl"
    echo "$skill_dir/browser/browser-get.mjs:$skill_tpl_dir/browser/browser-get.mjs.tpl"
    echo "$skill_dir/browser/package.json:$skill_tpl_dir/browser/package.json.tpl"
    echo "$skill_dir/browser/package-lock.json:$skill_tpl_dir/browser/package-lock.json.tpl"
  }

  # True (0) if every skill file is present and the Playwright dependency is installed.
  function _skill_installed() {
    local pair
    while IFS= read -r pair; do
      [ -f "${pair%%:*}" ] || return 1
    done < <(_skill_files)
    [ -d "$skill_dir/browser/node_modules/playwright" ]
  }

  # True (0) if the installed skill carries the same version as the template.
  function _skill_current() {
    [ "$(_file_version "$skill_dir/SKILL.md")" = "$(_file_version "$skill_tpl_dir/SKILL.md.tpl")" ]
  }

  # Offers to store an API token ($1, e.g. TIMESHEET_API_TOKEN) in
  # ~/.claude/.env. $2 names what needs it, $3 says where to create one. Only
  # asks when the token is missing and we have a terminal; otherwise just
  # prints the hint.
  function _setup_env_token() {
    local var="$1" what="$2" hint="$3"
    local env_file="$claude_dir/.env"
    if [ -f "$env_file" ] && grep -q "^$var=." "$env_file"; then
      # Sanctum tokens contain '|': quote an unquoted value so the file stays
      # safe to source.
      if grep -q "^$var=[^\"']" "$env_file"; then
        (umask 077; sed "s/^$var=\(.*\)\$/$var=\"\1\"/" "$env_file" > "$env_file.tmp")
        mv "$env_file.tmp" "$env_file"
        chmod 600 "$env_file"
        echo -e "${__green}✓${__reset} Quoted $var in $env_file"
      fi
      echo -e "${__green}✓${__reset} $var is set in $env_file"
      return 0
    fi

    echo -e "The $what needs a ${__bold}$var${__reset}."
    echo -e "$hint"

    _confirm "Set $var now?"
    case $? in
      1) echo -e "Skipped. Add ${__bold}$var=<token>${__reset} to $env_file later."; return 0 ;;
      2) echo -e "Then add it to $env_file as ${__bold}$var=<token>${__reset}."; return 0 ;;
    esac

    local token
    read -r -s -p "Paste your token here (leave empty to skip): " token < /dev/tty
    echo
    if [ -z "$token" ]; then
      echo -e "Skipped. Add ${__bold}$var=<token>${__reset} to $env_file later."
      return 0
    fi

    mkdir -p "$claude_dir"
    # Replace an existing empty/old entry instead of appending a duplicate.
    if [ -f "$env_file" ] && grep -q "^$var=" "$env_file"; then
      (umask 077; grep -v "^$var=" "$env_file" > "$env_file.tmp")
      mv "$env_file.tmp" "$env_file"
    fi
    (umask 077; printf '%s="%s"\n' "$var" "$token" >> "$env_file")
    chmod 600 "$env_file"
    echo -e "${__green}Saved${__reset} the token in $env_file"
  }

  # Installs the timesheet skill and runs npm install for its Playwright
  # dependency. Existing files are only overwritten with --force.
  function _install_skill() {
    local force="$1" pair target template
    local refresh=1
    # Skill files belong together: when SKILL.md is outdated, refresh them all.
    if [ -f "$skill_dir/SKILL.md" ] && ! _skill_current; then
      refresh=0
      local installed_version
      installed_version=$(_file_version "$skill_dir/SKILL.md")
      echo -e "timesheet skill is outdated (installed: ${__bold}${installed_version:-unversioned}${__reset}, available: ${__bold}$(_file_version "$skill_tpl_dir/SKILL.md.tpl")${__reset}), updating."
    fi

    if ! type -P npm >/dev/null 2>&1; then
      echo -e "${__red}npm is not installed.${__reset} The timesheet skill needs it for Playwright. Install Node.js first, then re-run this command."
      return 1
    fi

    while IFS= read -r pair; do
      target="${pair%%:*}"
      template="${pair##*:}"

      if [ ! -f "$template" ]; then
        echo -e "${__red}Template not found:${__reset} $template"
        continue
      fi

      if [ -f "$target" ] && [ "$force" -ne 0 ] && [ "$refresh" -ne 0 ]; then
        echo -e "Up to date, skipped: $target ${__blue}(--force to overwrite)${__reset}"
        continue
      fi

      mkdir -p "$(dirname "$target")"
      cp "$template" "$target"
      echo -e "${__green}Installed${__reset} $target"
    done < <(_skill_files)

    chmod +x "$skill_dir/scripts/timesheet.sh" 2>/dev/null

    if [ -d "$skill_dir/browser/node_modules/playwright" ]; then
      echo -e "${__green}✓${__reset} timesheet skill dependencies already installed"
    else
      (cd "$skill_dir/browser" && npm install --no-audit --no-fund) \
        && echo -e "${__green}Installed${__reset} timesheet skill dependencies" \
        || echo -e "${__red}npm install failed.${__reset} Run it yourself: ${__blue}cd $skill_dir/browser && npm install${__reset}"
    fi

    echo
    _setup_env_token TIMESHEET_API_TOKEN "timesheet skill" \
      "Create one in the Timesheet app under ${__blue}/profiel${__reset} → API-tokens (tick the write ability if the skill should book hours)."
  }

  # Installs the dashboard API skill (one SKILL.md). Optional: when it is not
  # installed yet, ask first (no terminal = skip). An up-to-date copy is only
  # overwritten with --force; an outdated one is always refreshed.
  function _install_dashboard_skill() {
    local force="$1" target="$dashboard_skill_dir/SKILL.md"

    if [ ! -f "$dashboard_skill_tpl" ]; then
      echo -e "${__red}Template not found:${__reset} $dashboard_skill_tpl"
      return 1
    fi

    local file_status
    file_status=$(_file_status "$target" "$dashboard_skill_tpl")
    if [ "$file_status" = "missing" ] && ! _confirm "Install the optional Label Vier Dashboard skill (websites, plugins, logs, contacts)?"; then
      echo "Skipped the dashboard skill. Run this install again to add it later."
      return 0
    fi
    if [ "$file_status" = "ok" ] && [ "$force" -ne 0 ]; then
      echo -e "Up to date, skipped: $target (version $(_file_version "$target")) ${__blue}(--force to overwrite)${__reset}"
    else
      if [ "$file_status" = "outdated" ]; then
        local old_version
        old_version=$(_file_version "$target")
        echo -e "dashboard skill is outdated (installed: ${__bold}${old_version:-unversioned}${__reset}, available: ${__bold}$(_file_version "$dashboard_skill_tpl")${__reset}), updating."
      fi
      mkdir -p "$dashboard_skill_dir"
      cp "$dashboard_skill_tpl" "$target"
      echo -e "${__green}Installed${__reset} $target"
    fi

    echo
    _setup_env_token LV_DASHBOARD_API_KEY "dashboard skill" \
      "Create one in the dashboard: Nova → user menu → ${__blue}API keys${__reset} → Create API key (read-only unless the skill should edit contacts)."
  }

  # "target file:template file" pairs of the GTM/GA4 skill.
  function _gtm_skill_files() {
    echo "$gtm_skill_dir/SKILL.md:$gtm_skill_tpl_dir/SKILL.md.tpl"
    echo "$gtm_skill_dir/requirements.txt:$gtm_skill_tpl_dir/requirements.txt.tpl"
    echo "$gtm_skill_dir/scripts/gtm_common.py:$gtm_skill_tpl_dir/scripts/gtm_common.py.tpl"
    echo "$gtm_skill_dir/scripts/gtm_check.py:$gtm_skill_tpl_dir/scripts/gtm_check.py.tpl"
    echo "$gtm_skill_dir/scripts/gtm_export.py:$gtm_skill_tpl_dir/scripts/gtm_export.py.tpl"
    echo "$gtm_skill_dir/scripts/ga4_find_property.py:$gtm_skill_tpl_dir/scripts/ga4_find_property.py.tpl"
    echo "$gtm_skill_dir/scripts/ga4_top_pages.py:$gtm_skill_tpl_dir/scripts/ga4_top_pages.py.tpl"
  }

  # Creates the skill's Python venv and installs its requirements. Never a
  # hard failure: without python3 or when pip fails, say what to run by hand.
  function _setup_gtm_venv() {
    local venv="$gtm_skill_dir/.venv"
    if ! type -P python3 >/dev/null 2>&1; then
      echo -e "${__red}python3 is not installed.${__reset} The GTM skill needs it for its scripts. Install Python 3 (${__blue}brew install python${__reset}), then re-run this command."
      return 0
    fi
    if [ -x "$venv/bin/python" ] && "$venv/bin/python" -c 'import googleapiclient, google.auth' >/dev/null 2>&1; then
      echo -e "${__green}✓${__reset} GTM skill dependencies already installed"
      return 0
    fi
    if python3 -m venv "$venv" && "$venv/bin/pip" install --quiet -r "$gtm_skill_dir/requirements.txt"; then
      echo -e "${__green}Installed${__reset} GTM skill dependencies in $venv"
    else
      echo -e "${__red}Could not set up the GTM skill's Python environment.${__reset} Run it yourself: ${__blue}python3 -m venv $venv && $venv/bin/pip install -r $gtm_skill_dir/requirements.txt${__reset}"
    fi
  }

  # True when the JSON on stdin is a service account key: type service_account
  # plus a non-empty client_email and private_key (the check gtm_common.py
  # does too). Never prints anything, so the key stays out of the output.
  function _gtm_key_stdin_valid() {
    if type -P jq >/dev/null 2>&1; then
      jq -e '.type == "service_account" and (.client_email | strings | length > 0) and (.private_key | strings | length > 0)' >/dev/null 2>&1
    elif type -P python3 >/dev/null 2>&1; then
      python3 -I -c 'import json, sys; d = json.load(sys.stdin); sys.exit(0 if d.get("type") == "service_account" and d.get("client_email") and d.get("private_key") else 1)' >/dev/null 2>&1
    else
      local text
      text=$(cat)
      printf '%s' "$text" | grep -q '"type"[[:space:]]*:[[:space:]]*"service_account"' &&
        printf '%s' "$text" | grep -q '"client_email"' &&
        printf '%s' "$text" | grep -q '"private_key"'
    fi
  }

  # True when $1 is a readable file holding a service account key.
  function _gtm_key_valid() {
    [ -f "$1" ] || return 1
    _gtm_key_stdin_valid < "$1"
  }

  # Prints the client_email of the key JSON on stdin (never the rest of it).
  function _gtm_key_email() {
    if type -P jq >/dev/null 2>&1; then
      jq -r '.client_email // empty' 2>/dev/null
    elif type -P python3 >/dev/null 2>&1; then
      python3 -I -c 'import json, sys; print(json.load(sys.stdin).get("client_email", ""))' 2>/dev/null
    fi
  }

  # Makes sure the GTM scripts find the Google service account key (lv-reporting)
  # at the fixed location. Asks for the whole JSON, pasted silently (a path
  # still works), checks that it is a service account key and saves it with
  # mode 600. The contents are never printed or written anywhere else, and a
  # missing terminal, empty answer or invalid key only leads to a hint: the
  # install goes on.
  function _setup_gtm_key() {
    local hint="Keep the key in a password manager (e.g. Apple Passwords, item lv-reporting) and paste the whole JSON when the CLI asks for it, or put it in ${__blue}$gtm_key_shown${__reset} yourself (or point ${__bold}GTM_SERVICE_ACCOUNT_FILE${__reset} at it). It never goes in a repo or a chat."

    echo
    if _gtm_key_valid "$gtm_key_file"; then
      echo -e "${__green}✓${__reset} GTM service account key found at $gtm_key_shown"
      return 0
    fi

    echo -e "The GTM skill needs the Google service account key (lv-reporting)."
    echo -e "Get it from your password manager and paste the whole JSON (nothing is shown while you paste). Enter on an empty line skips this."
    local answer rc=0
    answer=$(_ask_secret_input "Service account JSON: ") || rc=$?
    if [ "$rc" -eq 2 ]; then
      echo -e "No terminal to ask on. $hint"
      return 0
    fi
    if [ -z "$answer" ]; then
      echo -e "Skipped. $hint"
      return 0
    fi

    case "$answer" in
      /*|\~*)
        # A path instead of the JSON: the old way, still supported.
        local path="${answer/#\~/$HOME}"
        if [ ! -f "$path" ]; then
          echo -e "${__red}File not found:${__reset} $path. $hint"
          return 0
        fi
        if ! _gtm_key_valid "$path"; then
          echo -e "${__red}That is not a service account key${__reset} (needs type service_account, client_email and private_key): $path. $hint"
          return 0
        fi
        if [ "$path" -ef "$gtm_key_file" ]; then
          echo -e "${__green}✓${__reset} GTM service account key found at $gtm_key_shown"
          return 0
        fi
        mkdir -p "$(dirname "$gtm_key_file")"
        (umask 077; cp "$path" "$gtm_key_file")
        chmod 600 "$gtm_key_file"
        echo -e "${__green}Saved${__reset} the key in $gtm_key_shown"
        return 0
        ;;
    esac

    if ! printf '%s\n' "$answer" | _gtm_key_stdin_valid; then
      echo -e "${__red}That is not a service account key${__reset} (needs valid JSON with type service_account, client_email and private_key). Nothing was saved. $hint"
      return 0
    fi
    mkdir -p "$(dirname "$gtm_key_file")"
    (umask 077; printf '%s\n' "$answer" > "$gtm_key_file")
    chmod 600 "$gtm_key_file"
    local email
    email=$(printf '%s\n' "$answer" | _gtm_key_email)
    echo -e "${__green}Saved${__reset} the key${email:+ for $email} in $gtm_key_shown"
  }

  # Installs the optional GTM/GA4 skill (several files + a venv). When it is
  # not installed yet, ask first (no terminal = skip). An up-to-date copy is
  # only overwritten with --force; an outdated one is always refreshed. The
  # service account key is only copied from a path the user gives, never printed.
  function _install_gtm_skill() {
    local force="$1" target="$gtm_skill_dir/SKILL.md"

    if [ ! -f "$gtm_skill_tpl_dir/SKILL.md.tpl" ]; then
      echo -e "${__red}Template not found:${__reset} $gtm_skill_tpl_dir/SKILL.md.tpl"
      return 1
    fi

    local file_status
    file_status=$(_file_status "$target" "$gtm_skill_tpl_dir/SKILL.md.tpl")
    if [ "$file_status" = "missing" ] && ! _confirm "Install the optional Google Tag Manager / GA4 skill (read-only containers and page views)?"; then
      echo "Skipped the GTM skill. Run this install again to add it later."
      return 0
    fi

    local refresh=0
    if [ "$file_status" = "ok" ] && [ "$force" -ne 0 ]; then
      refresh=1
    elif [ "$file_status" = "outdated" ]; then
      local old_version
      old_version=$(_file_version "$target")
      echo -e "GTM skill is outdated (installed: ${__bold}${old_version:-unversioned}${__reset}, available: ${__bold}$(_file_version "$gtm_skill_tpl_dir/SKILL.md.tpl")${__reset}), updating."
    fi

    if [ "$refresh" -eq 1 ]; then
      echo -e "Up to date, skipped: $gtm_skill_dir (version $(_file_version "$target")) ${__blue}(--force to overwrite)${__reset}"
    else
      local pair file template
      while IFS= read -r pair; do
        file="${pair%%:*}"
        template="${pair##*:}"
        if [ ! -f "$template" ]; then
          echo -e "${__red}Template not found:${__reset} $template"
          continue
        fi
        mkdir -p "$(dirname "$file")"
        cp "$template" "$file"
        echo -e "${__green}Installed${__reset} $file"
      done < <(_gtm_skill_files)
    fi

    _setup_gtm_venv
    _setup_gtm_key
  }

  # Removes the GTM skill directory (incl. venv). The key in
  # ~/.config/labelvier is the user's own and is left alone.
  function _remove_gtm_skill() {
    if [ -d "$gtm_skill_dir" ]; then
      rm -rf "$gtm_skill_dir"
      echo -e "${__green}Removed${__reset} $gtm_skill_dir"
    fi
  }

  # Removes the dashboard skill directory. The key in ~/.claude/.env stays.
  function _remove_dashboard_skill() {
    if [ -d "$dashboard_skill_dir" ]; then
      rm -rf "$dashboard_skill_dir"
      echo -e "${__green}Removed${__reset} $dashboard_skill_dir"
    fi
  }

  # Removes the timesheet skill directory (incl. node_modules). The token in
  # ~/.claude/.env is the user's own and is left alone.
  function _remove_skill() {
    if [ -d "$skill_dir" ]; then
      rm -rf "$skill_dir"
      echo -e "${__green}Removed${__reset} $skill_dir"
    fi
  }

  # True (0) if the toon hook script is both present and registered in
  # settings.json. Falls back to a plain file check when jq isn't installed.
  function _hook_registered() {
    [ -f "$hook_path" ] || return 1

    if ! type -P jq >/dev/null 2>&1 || [ ! -f "$settings_file" ]; then
      return 1
    fi

    jq -e --arg cmd "$hook_path" \
      '(.hooks.PreToolUse // []) | any(.[].hooks[]?; .command == $cmd)' \
      "$settings_file" >/dev/null 2>&1
  }

  # Installs the hook script and registers it for the Bash tool. Safe to
  # re-run: it replaces its own entry rather than duplicating it.
  function _install_hook() {
    _require_jq
    _require_toon

    if [ ! -f "$hook_template" ]; then
      echo -e "${__red}Hook template not found:${__reset} $hook_template"
      exit 1
    fi

    mkdir -p "$hooks_dir"
    cp "$hook_template" "$hook_path"
    chmod +x "$hook_path"
    echo -e "${__green}Installed${__reset} $hook_path"

    _prepare_settings_file

    # The "if" filter keeps the hook from spawning on every single bash command.
    local entry
    entry=$(jq -n --arg cmd "$hook_path" '{
      type: "command",
      command: $cmd,
      "if": "Bash(basecamp *)",
      statusMessage: "TOON-ifying basecamp output"
    }')

    local tmp_file="$settings_file.tmp"
    # Drop any earlier copy first so running this twice stays idempotent,
    # then append to the existing Bash matcher group (or create one).
    jq --arg cmd "$hook_path" --argjson entry "$entry" '
      .hooks //= {}
      | .hooks.PreToolUse //= []
      | .hooks.PreToolUse |= map(.hooks |= map(select(.command != $cmd)))
      | if any(.hooks.PreToolUse[]; .matcher == "Bash")
        then .hooks.PreToolUse |= map(if .matcher == "Bash" then .hooks += [$entry] else . end)
        else .hooks.PreToolUse += [{matcher: "Bash", hooks: [$entry]}]
        end
    ' "$settings_file" > "$tmp_file"
    _write_settings "$tmp_file"

    echo -e "${__green}Registered${__reset} the hook in $settings_file (backup: $settings_file.bak)"
    echo -e "From now on Claude Code pipes ${__blue}basecamp${__reset} output through TOON. Restart a running session (or open ${__blue}/hooks${__reset} once) to pick it up."
  }

  # Removes the hook registration and the hook script itself.
  function _remove_hook() {
    _require_jq

    if [ ! -f "$settings_file" ]; then
      echo "Nothing to remove: $settings_file does not exist."
    else
      _prepare_settings_file

      local tmp_file="$settings_file.tmp"
      # Remove our entry, then clean up any matcher group it left empty.
      jq --arg cmd "$hook_path" '
        if (.hooks.PreToolUse | type) == "array" then
          .hooks.PreToolUse |= (
            map(.hooks |= map(select(.command != $cmd)))
            | map(select((.hooks | length) > 0))
          )
          | if (.hooks.PreToolUse | length) == 0 then del(.hooks.PreToolUse) else . end
        else . end
      ' "$settings_file" > "$tmp_file"
      _write_settings "$tmp_file"

      echo -e "${__green}Unregistered${__reset} the hook from $settings_file (backup: $settings_file.bak)"
    fi

    if [ -f "$hook_path" ]; then
      rm -f "$hook_path"
      echo -e "${__green}Removed${__reset} $hook_path"
    else
      echo "No hook script found at $hook_path"
    fi
  }

  # CLAUDE.md is the user's own file — we never overwrite or template it.
  # This creates it empty if it's missing and maintains one version-stamped
  # block in it that holds the @labelvier/... refs; everything outside that
  # block is left untouched. A block with another version is replaced, and
  # bare ref lines from before the block existed are folded into it.
  function _append_missing_refs() {
    if [ ! -f "$claude_md" ]; then
      mkdir -p "$claude_dir"
      : > "$claude_md"
      echo -e "${__green}Created${__reset} $claude_md (empty)"
    fi

    local installed
    installed=$(_snippet_version)
    if [ "$installed" = "$snippet_version" ]; then
      echo -e "${__green}✓${__reset} CLAUDE.md snippet is up to date (version $snippet_version)"
      return 0
    fi

    _strip_snippet
    {
      printf '\n%s\n' "$snippet_start"
      local ref
      for ref in $snippet_refs; do echo "$ref"; done
      echo "$snippet_end"
    } >> "$claude_md"

    if [ -n "$installed" ]; then
      echo -e "${__green}Updated${__reset} the labelvier snippet in $claude_md (version $installed → $snippet_version)"
    else
      echo -e "${__green}Added${__reset} the labelvier snippet (version $snippet_version) to $claude_md"
    fi
  }

  # Removes the managed block and any legacy bare ref lines from CLAUDE.md.
  # The block is only dropped when its end marker really follows; a start
  # marker without an end marker is left alone (never delete to end of file).
  # Writes through `cat >` so a symlinked CLAUDE.md stays a symlink, and keeps
  # a .bak of the original.
  function _strip_snippet() {
    [ -f "$claude_md" ] || return 0
    _strip_block "$claude_md"
    local tmp_file="$claude_md.tmp" ref
    cp "$claude_md" "$tmp_file"
    for ref in $snippet_refs; do
      grep -vxF "$ref" "$tmp_file" > "$tmp_file.2"
      mv "$tmp_file.2" "$tmp_file"
    done
    cat "$tmp_file" > "$claude_md"
    rm -f "$tmp_file"
  }

  # Removes a marker-fenced block from file $1 (see _strip_snippet for the
  # rules). $2/$3 are awk regexes for the start and end marker lines; the
  # default is the labelvier-ai:start/end block. Keeps a .bak and writes
  # through `cat >`.
  function _strip_block() {
    local file="$1"
    local start_re="${2:-^<!-- labelvier-ai:start version=.* -->[[:space:]]*\$}"
    local end_re="${3:-^<!-- labelvier-ai:end -->[[:space:]]*\$}"
    [ -f "$file" ] || return 0
    local tmp_file="$file.tmp"
    cp "$file" "$file.bak"
    awk -v start_re="$start_re" -v end_re="$end_re" '
      $0 ~ start_re { if (inblock) printf "%s", buf; inblock=1; buf=$0 ORS; next }
      inblock { buf=buf $0 ORS; if ($0 ~ end_re) { inblock=0; buf="" } ; next }
      { print }
      END { if (inblock) printf "%s", buf }
    ' "$file" > "$tmp_file"
    cat "$tmp_file" > "$file"
    rm -f "$tmp_file"
  }

  # Inverse of _append_missing_refs, for uninstall: removes only the snippet
  # (or legacy ref lines) added by this command, plus the @RTK.md line that
  # `rtk init -g` adds but — unlike its own --uninstall — never removes. Never
  # the file itself or anything else in it.
  function _remove_refs() {
    [ -f "$claude_md" ] || return 0

    if [ -n "$(_snippet_version)" ] || grep -qE '^@labelvier/(GLOBAL|CLI|WORDPRESS|ANGULAR)\.md$' "$claude_md"; then
      _strip_snippet
      echo -e "${__green}Removed${__reset} the labelvier snippet from $claude_md"
    fi

    if grep -qxF "@RTK.md" "$claude_md"; then
      grep -vxF "@RTK.md" "$claude_md" > "$claude_md.tmp"
      cat "$claude_md.tmp" > "$claude_md"
      rm -f "$claude_md.tmp"
      echo -e "${__green}Removed${__reset} @RTK.md from $claude_md"
    fi
  }

  # ---------------------------------------------------------------------------
  # @function claude
  # @description Installs the global GLOBAL.md/CLI.md/WORDPRESS.md/ANGULAR.md/BACKEND.md config (wired into your own CLAUDE.md; BACKEND.md loads LARAVEL.md on demand), the timesheet skill, the optional dashboard and GTM/GA4 skills, the toon hook, rtk, fa and the caveman plugin. Subcommands: install, uninstall.
  # ---------------------------------------------------------------------------
  function claude() {
    case "$1" in
      install|uninstall)
        if [[ "$2" == "--help" ]]; then
          _claude_subcommand_description "$1"
          return
        fi
        "_claude_$1" "${@:2}"
        ;;
      ""|-*)
        # No subcommand, or it looks like a flag (e.g. a bare `--help`).
        _claude_documentation
        ;;
      *)
        # A subcommand name was typed but it doesn't exist.
        echo -e "${__red}✗${__reset} Unknown command: ${__bold}$1${__reset}"
        echo
        _claude_documentation
        return 1
        ;;
    esac
  }

  # Second-level subcommand descriptions, hand-written because
  # _echo_documentation only reads the flat "# @function" list of this file,
  # which belongs to `labelvier ai` (install/uninstall must stay out of it).
  # Shared between the full doc below and `claude <sub> --help`.
  function _claude_subcommand_description() {
    case "$1" in
      install) echo -e "${__bold}install${__reset} - Installs config files, the timesheet skill, the optional dashboard and GTM/GA4 skills, the toon hook, rtk, fa and the caveman plugin. Flags: --force, --skip-hook" ;;
      uninstall) echo -e "${__bold}uninstall${__reset} - Removes the toon hook and config files (asks for confirmation)" ;;
      *) echo -e "${__bold}$1${__reset}" ;;
    esac
  }

  function _claude_documentation() {
    echo -e "${__bold}labelvier ai claude${__reset} — Claude Code setup for Label Vier projects."
    echo
    echo -e "${__bold}Available functions:${__reset}"
    echo -e "  $(_claude_subcommand_description install)"
    echo -e "  $(_claude_subcommand_description uninstall)"
    echo
    echo -e "Run ${__blue}labelvier ai check${__reset} for status."
  }

  # Copies template $2 to target $1 when the target is missing or carries
  # another version stamp (keeping a .bak of an outdated copy). $3 is the
  # force flag from _flag_is_present (0 = --force given: always overwrite).
  function _install_config_file() {
    local target="$1" template="$2" force="$3"

    if [ ! -f "$template" ]; then
      echo -e "${__red}Template not found:${__reset} $template"
      return 0
    fi

    local file_status
    file_status=$(_file_status "$target" "$template")
    if [ "$file_status" = "ok" ] && [ "$force" -ne 0 ]; then
      echo -e "Up to date, skipped: $target (version $(_file_version "$target")) ${__blue}(--force to overwrite)${__reset}"
      return 0
    fi

    if [ "$file_status" = "outdated" ]; then
      cp "$target" "$target.bak"
      local old_version
      old_version=$(_file_version "$target")
      echo -e "Updating $target: ${__bold}${old_version:-unversioned}${__reset} → $(_file_version "$template") (old copy: $target.bak)"
    fi

    cp "$template" "$target"
    chmod 600 "$target"
    echo -e "${__green}Installed${__reset} $target"
  }

  # Creates missing config files from their tpl template and installs the
  # toon hook. Never overwrites an existing config file unless --force is
  # passed. CLAUDE.md itself is never templated/overwritten — it only gets
  # the missing @labelvier/... lines appended (see _append_missing_refs), so
  # personal content in it is never touched. --skip-hook skips the toon hook
  # step.
  function _claude_install() {
    local force=1
    _flag_is_present force "$@" && force=0

    mkdir -p "$labelvier_dir"

    local pair
    while IFS= read -r pair; do
      _install_config_file "${pair%%:*}" "${pair##*:}" "$force"
    done < <(_claude_files)

    _append_missing_refs

    echo
    _install_skill "$force"

    echo
    _install_dashboard_skill "$force"

    echo
    _install_gtm_skill "$force"

    echo
    _require_rtk

    echo
    _require_fa

    echo
    _install_caveman

    if _flag_is_present skip-hook "$@"; then
      echo "Skipped the toon hook (--skip-hook)."
    else
      echo
      _install_hook
    fi
  }

  # Removes the toon hook and the @labelvier/... refs it added to CLAUDE.md —
  # never the file itself, which holds personal/project edits.
  function _claude_uninstall() {
    echo -e "${__red}${__bold}Warning:${__reset} this removes everything ${__bold}labelvier ai claude install${__reset} sets up:"
    echo -e "  - the toon hook script and its registration in $settings_file"
    echo -e "  - the @labelvier/... and @RTK.md reference lines in CLAUDE.md (not the file itself)"
    echo -e "  - rtk's own artifacts (RTK.md, its Claude Code hook) via ${__bold}rtk init -g --uninstall${__reset}, if rtk is installed"
    echo -e "  - the caveman plugin and its marketplace registration, if installed"
    echo -e "  - the timesheet skill ($skill_dir), if installed"
    echo -e "  - the dashboard skill ($dashboard_skill_dir), if installed"
    echo -e "  - the GTM skill ($gtm_skill_dir, incl. its venv; not your key in ~/.config/labelvier), if installed"

    local pair target
    while IFS= read -r pair; do
      target="${pair%%:*}"
      [ -f "$target" ] && echo -e "  - $target"
    done < <(_claude_files)

    echo
    local answer
    read -p "Continue? [y/N] " answer
    case "$answer" in
      [yY]*) ;;
      *) echo "Aborted."; exit 1 ;;
    esac

    _remove_hook
    _remove_caveman
    _remove_skill
    _remove_dashboard_skill
    _remove_gtm_skill

    # Delegate to rtk's own uninstall rather than reimplementing it — it
    # removes RTK.md, its settings.json hook entry, and usually the @RTK.md
    # line too; _remove_refs below is just a safety net in case it doesn't.
    if type -P rtk >/dev/null 2>&1; then
      rtk init -g --uninstall --auto-patch || echo -e "${__red}rtk init -g --uninstall failed.${__reset} Run it yourself: ${__blue}rtk init -g --uninstall${__reset}"
    fi
    _remove_refs

    while IFS= read -r pair; do
      target="${pair%%:*}"
      if [ -f "$target" ]; then
        rm -f "$target"
        echo -e "${__green}Removed${__reset} $target"
      fi
    done < <(_claude_files)

    # Only removes the directory when empty, so unrelated files someone put there survive.
    rmdir "$labelvier_dir" 2>/dev/null || true

    echo
    echo -e "${__bold}Done.${__reset} Restart your Claude Code session to pick up the changes."
  }

  # ---------------------------------------------------------------------------
  # @function mistral
  # @description Sets up Mistral Vibe: the GLOBAL/CLI/WORDPRESS/ANGULAR/BACKEND config in ~/.vibe/AGENTS.md, LARAVEL.md, the timesheet/dashboard/GTM/basecamp skills, rtk and caveman. Subcommands: install, uninstall.
  # ---------------------------------------------------------------------------
  function mistral() {
    case "$1" in
      install|uninstall)
        if [[ "$2" == "--help" ]]; then
          _mistral_subcommand_description "$1"
          return
        fi
        "_mistral_$1" "${@:2}"
        ;;
      ""|-*)
        # No subcommand, or it looks like a flag (e.g. a bare `--help`).
        _mistral_documentation
        ;;
      *)
        # A subcommand name was typed but it doesn't exist.
        echo -e "${__red}✗${__reset} Unknown command: ${__bold}$1${__reset}"
        echo
        _mistral_documentation
        return 1
        ;;
    esac
  }

  # Second-level subcommand descriptions, hand-written for the same reason as
  # the claude ones.
  function _mistral_subcommand_description() {
    case "$1" in
      install) echo -e "${__bold}install${__reset} - Writes the labelvier block into $vibe_agents_md, installs LARAVEL.md, links the skills and wires rtk and caveman. Flags: --force, --skip-caveman" ;;
      uninstall) echo -e "${__bold}uninstall${__reset} - Removes the labelvier block, LARAVEL.md, the skill links, rtk's Vibe hook and caveman (asks for confirmation)" ;;
      *) echo -e "${__bold}$1${__reset}" ;;
    esac
  }

  function _mistral_documentation() {
    echo -e "${__bold}labelvier ai mistral${__reset} — Mistral Vibe setup for Label Vier projects."
    echo
    echo -e "${__bold}Available functions:${__reset}"
    echo -e "  $(_mistral_subcommand_description install)"
    echo -e "  $(_mistral_subcommand_description uninstall)"
    echo
    echo -e "Run ${__blue}labelvier ai check${__reset} for status."
  }

  # True (0) if this machine uses Mistral Vibe: the binary or its config dir.
  function _vibe_present() {
    type -P vibe >/dev/null 2>&1 || [ -d "$vibe_dir" ]
  }

  # Version the managed block in AGENTS.md should carry, e.g. "1-1-3-1-1":
  # the layout version, then the stamp of every inlined template.
  function _vibe_block_version() {
    local version="$vibe_layout_version" name
    for name in $vibe_inline; do
      version="$version-$(_file_version "$claude_tpl_dir/labelvier/$name.md.tpl")"
    done
    echo "$version"
  }

  # Version of the managed block in AGENTS.md. Empty when there is none.
  function _vibe_installed_version() {
    [ -f "$vibe_agents_md" ] || return 0
    sed -n 's/^<!-- labelvier-ai:start version=\([0-9][0-9.-]*\) -->$/\1/p' "$vibe_agents_md" | head -n 1
  }

  # Prints the managed block: the inlined templates without their version
  # stamps, with the LARAVEL.md path pointed at the Vibe copy.
  function _vibe_block() {
    local laravel_dir="$vibe_labelvier_dir"
    case "$laravel_dir" in
      "$HOME"/*) laravel_dir="~${laravel_dir#"$HOME"}" ;;
    esac

    echo "<!-- labelvier-ai:start version=$(_vibe_block_version) -->"
    echo "<!-- Managed by 'labelvier ai mistral install': edits inside this block are overwritten. -->"
    local name
    for name in $vibe_inline; do
      echo
      sed -e '/labelvier-ai-version:/d' -e "s#~/\.claude/labelvier/#$laravel_dir/#g" "$claude_tpl_dir/labelvier/$name.md.tpl"
    done
    echo
    echo "<!-- labelvier-ai:end -->"
  }

  # Removes the managed block (or, with start/end regexes as $1/$2, another
  # fenced block) from AGENTS.md plus the blank lines it leaves at the end,
  # so repeated installs don't grow the file.
  function _strip_vibe_block() {
    _strip_block "$vibe_agents_md" "$@"
    awk '{ line[NR] = $0 } END { n = NR; while (n > 0 && line[n] ~ /^[[:space:]]*$/) n--; for (i = 1; i <= n; i++) print line[i] }' \
      "$vibe_agents_md" > "$vibe_agents_md.tmp"
    cat "$vibe_agents_md.tmp" > "$vibe_agents_md"
    rm -f "$vibe_agents_md.tmp"
  }

  # Puts the content of file $3 in AGENTS.md in place of the block fenced by
  # start/end regexes $1/$2, so the block keeps its spot. Appends it (after
  # one blank line) when there is no complete block yet. Keeps a .bak.
  function _put_vibe_block() {
    local start_re="$1" end_re="$2" content="$3"
    [ -f "$vibe_agents_md" ] || : > "$vibe_agents_md"
    cp "$vibe_agents_md" "$vibe_agents_md.bak"

    if awk -v s="$start_re" -v e="$end_re" '$0 ~ s { b=1 } b && $0 ~ e { f=1 } END { exit !f }' "$vibe_agents_md"; then
      awk -v s="$start_re" -v e="$end_re" -v content="$content" '
        !done && $0 ~ s { inblock=1; while ((getline line < content) > 0) print line; next }
        inblock { if ($0 ~ e) { inblock=0; done=1 } ; next }
        { print }
      ' "$vibe_agents_md" > "$vibe_agents_md.tmp"
      cat "$vibe_agents_md.tmp" > "$vibe_agents_md"
      rm -f "$vibe_agents_md.tmp"
    else
      [ -s "$vibe_agents_md" ] && echo >> "$vibe_agents_md"
      cat "$content" >> "$vibe_agents_md"
    fi
  }

  # Skills shared with Vibe as symlinks to their Claude Code / Basecamp copy,
  # as "name:source dir:required". One copy on disk, so a Claude install or
  # update reaches Vibe as well, and the paths inside SKILL.md
  # (~/.claude/skills/..., ~/.claude/.env) stay valid. Optional skills are
  # only linked when their source is installed.
  function _vibe_skill_links() {
    echo "timesheet:$skill_dir:required"
    echo "label-vier-dashboard-api:$dashboard_skill_dir:optional"
    echo "gtm:$gtm_skill_dir:optional"
    echo "basecamp:$HOME/.agents/skills/basecamp:optional"
  }

  # True (0) if $1 is a symlink that points at $2.
  function _is_link_to() {
    [ -L "$1" ] && [ "$(readlink "$1")" = "$2" ]
  }

  # Links each skill from _vibe_skill_links into $vibe_dir/skills. Never
  # replaces a real directory someone put there.
  function _link_vibe_skills() {
    mkdir -p "$vibe_dir/skills"
    local entry name source kind target
    while IFS= read -r entry; do
      name="${entry%%:*}"
      kind="${entry##*:}"
      source="${entry#*:}"
      source="${source%:*}"
      target="$vibe_dir/skills/$name"

      if [ ! -f "$source/SKILL.md" ]; then
        if [ "$kind" = "required" ]; then
          echo -e "${__red}Skipped the $name skill:${__reset} $source is not installed. Run ${__blue}labelvier ai claude install${__reset} first."
        fi
        continue
      fi

      if _is_link_to "$target" "$source"; then
        echo -e "${__green}✓${__reset} $name skill already linked"
      elif [ -e "$target" ] && [ ! -L "$target" ]; then
        echo -e "${__red}Skipped the $name skill:${__reset} $target already exists and is not a link."
      else
        ln -sfn "$source" "$target"
        echo -e "${__green}Linked${__reset} $target → $source"
      fi
    done < <(_vibe_skill_links)
  }

  # Removes only the links _link_vibe_skills made.
  function _unlink_vibe_skills() {
    local entry name source target
    while IFS= read -r entry; do
      name="${entry%%:*}"
      source="${entry#*:}"
      source="${source%:*}"
      target="$vibe_dir/skills/$name"
      if _is_link_to "$target" "$source"; then
        rm -f "$target"
        echo -e "${__green}Removed${__reset} $target"
      fi
    done < <(_vibe_skill_links)
  }

  # rtk ships its own Vibe integration: hooks.toml + prompts/rtk.md.
  function _wire_vibe_rtk() {
    if ! type -P rtk >/dev/null 2>&1; then
      echo -e "${__red}Skipped rtk:${__reset} it is not installed. Run ${__blue}labelvier ai claude install${__reset} first."
      return 0
    fi
    rtk init -g --agent vibe --auto-patch \
      || echo -e "${__red}rtk init for Vibe failed.${__reset} Run it yourself: ${__blue}rtk init -g --agent vibe${__reset}"
  }

  # True (0) if rtk reports nothing left to change for Vibe.
  function _vibe_rtk_wired() {
    ! rtk init -g --agent vibe --dry-run 2>&1 | grep -q '^\[dry-run\] would'
  }

  # Caveman has no Vibe plugin; its skills go in through the `skills` CLI
  # (npx), the way caveman's own installer does it. -g puts them in
  # $VIBE_HOME/skills; run from $HOME so nothing lands in a project.
  function _vibe_caveman_installed() {
    [ -f "$vibe_caveman_skill" ]
  }

  # The caveman block as it is in AGENTS.md now (empty when there is none).
  function _vibe_caveman_block() {
    [ -f "$vibe_agents_md" ] || return 0
    awk -v start_re="$vibe_caveman_start_re" -v end_re="$vibe_caveman_end_re" '
      $0 ~ start_re { inblock=1 }
      inblock { print }
      inblock && $0 ~ end_re { exit }
    ' "$vibe_agents_md"
  }

  # The always-on block AGENTS.md should hold: the caveman SKILL.md without
  # its YAML frontmatter, between caveman's markers.
  function _vibe_caveman_wanted() {
    echo "<!-- caveman-begin -->"
    awk 'NR == 1 && /^---[[:space:]]*$/ { fm=1; next } fm && /^---[[:space:]]*$/ { fm=0; next } !fm' "$vibe_caveman_skill" \
      | sed -e '/./,$!d'
    echo "<!-- caveman-end -->"
  }

  # True (0) if AGENTS.md holds the always-on block as built from SKILL.md.
  function _vibe_caveman_active() {
    [ -f "$vibe_caveman_skill" ] && [ "$(_vibe_caveman_block)" = "$(_vibe_caveman_wanted)" ]
  }

  # Writes (or refreshes) the always-on block at the end of AGENTS.md.
  function _activate_vibe_caveman() {
    if _vibe_caveman_active; then
      echo -e "${__green}✓${__reset} caveman always on in $vibe_agents_md"
      return 0
    fi
    local block_file="$vibe_agents_md.caveman"
    _vibe_caveman_wanted > "$block_file"
    _put_vibe_block "$vibe_caveman_start_re" "$vibe_caveman_end_re" "$block_file"
    rm -f "$block_file"
    echo -e "${__green}Activated${__reset} caveman for every Vibe session in $vibe_agents_md"
  }

  function _install_vibe_caveman() {
    if _vibe_caveman_installed; then
      echo -e "${__green}✓${__reset} caveman skills for Vibe already installed"
      _activate_vibe_caveman
      return 0
    fi
    if ! _require_npm; then
      echo -e "${__red}Skipped caveman:${__reset} npm is not installed. Run ${__blue}labelvier setup tools${__reset} first."
      return 0
    fi

    ( cd "$HOME" && npx -y skills add JuliusBrussee/caveman --skill '*' -a mistral-vibe -g --yes ) < /dev/null

    if _vibe_caveman_installed; then
      echo -e "${__green}Installed${__reset} caveman skills for Vibe"
      _activate_vibe_caveman
    else
      echo -e "${__red}Failed to install caveman for Vibe.${__reset} Run it yourself: ${__blue}npx skills add JuliusBrussee/caveman --skill '*' -a mistral-vibe -g${__reset}"
    fi
  }

  # Removes the caveman skills from Vibe only. The names come from the skills
  # CLI's global lock file (source JuliusBrussee/caveman), so other skills
  # stay. Falls back to just "caveman" when the lock file can't be read.
  function _remove_vibe_caveman() {
    if [ -n "$(_vibe_caveman_block)" ]; then
      _strip_vibe_block "$vibe_caveman_start_re" "$vibe_caveman_end_re"
      echo -e "${__green}Removed${__reset} the caveman always-on block from $vibe_agents_md"
    fi
    _vibe_caveman_installed || return 0
    # No _require_npm here: an uninstall must not offer to install node.
    if ! type -P npx >/dev/null 2>&1 && ! { _load_nvm >/dev/null 2>&1 && type -P npx >/dev/null 2>&1; }; then
      echo "Skipping caveman removal for Vibe: npm is not installed."
      return 0
    fi

    local lock="$HOME/.agents/.skill-lock.json" names=""
    if [ -f "$lock" ] && type -P jq >/dev/null 2>&1; then
      names=$(jq -r '.skills // {} | to_entries[] | select(.value.source == "JuliusBrussee/caveman") | .key' "$lock" 2>/dev/null | tr '\n' ' ')
    fi
    [ -n "$names" ] || names="caveman"

    # $names is unquoted on purpose: one argument per skill name.
    ( cd "$HOME" && npx -y skills remove $names -a mistral-vibe -g --yes ) < /dev/null \
      && echo -e "${__green}Removed${__reset} caveman skills from Vibe" \
      || echo -e "${__red}Removing caveman from Vibe failed.${__reset} Run it yourself: ${__blue}npx skills remove $names -a mistral-vibe -g${__reset}"
  }

  # AGENTS.md is the user's own file, like CLAUDE.md: created empty when
  # missing; only the managed block in it is replaced. --force rewrites an
  # up-to-date block and LARAVEL.md too.
  function _install_vibe_block() {
    local force="$1"

    mkdir -p "$vibe_labelvier_dir"
    _install_config_file "$vibe_labelvier_dir/LARAVEL.md" "$claude_tpl_dir/labelvier/LARAVEL.md.tpl" "$force"

    if [ ! -f "$vibe_agents_md" ]; then
      : > "$vibe_agents_md"
      echo -e "${__green}Created${__reset} $vibe_agents_md (empty)"
    fi

    local installed wanted
    installed=$(_vibe_installed_version)
    wanted=$(_vibe_block_version)
    if [ "$installed" = "$wanted" ] && [ "$force" -ne 0 ]; then
      echo -e "${__green}✓${__reset} labelvier block in $vibe_agents_md is up to date (version $wanted)"
      return 0
    fi

    local block_file="$vibe_agents_md.block"
    _vibe_block > "$block_file"
    _put_vibe_block '^<!-- labelvier-ai:start version=.* -->[[:space:]]*$' '^<!-- labelvier-ai:end -->[[:space:]]*$' "$block_file"
    rm -f "$block_file"

    if [ -n "$installed" ]; then
      echo -e "${__green}Updated${__reset} the labelvier block in $vibe_agents_md (version $installed → $wanted)"
    else
      echo -e "${__green}Added${__reset} the labelvier block (version $wanted) to $vibe_agents_md"
    fi
  }

  # The Vibe counterpart of `ai claude install`: config block, LARAVEL.md,
  # skill links, rtk and caveman. The toon hook stays Claude-only (Vibe hooks
  # are experimental). --skip-caveman leaves caveman out.
  function _mistral_install() {
    local force=1
    _flag_is_present force "$@" && force=0

    if ! _vibe_present; then
      echo -e "${__blue}Mistral Vibe was not found${__reset} ('vibe' is not on your PATH and $vibe_dir does not exist). Installing the config anyway."
    fi

    _install_vibe_block "$force"

    echo
    _link_vibe_skills

    echo
    _wire_vibe_rtk

    if _flag_is_present skip-caveman "$@"; then
      echo "Skipped caveman (--skip-caveman)."
    else
      echo
      _install_vibe_caveman
    fi

    echo
    echo -e "${__bold}Done.${__reset} Restart your Vibe session to pick up the changes."
  }

  # Removes what _mistral_install set up — never the AGENTS.md file itself,
  # nor the Claude Code copies the skill links point at.
  function _mistral_uninstall() {
    echo -e "${__red}${__bold}Warning:${__reset} this removes everything ${__bold}labelvier ai mistral install${__reset} sets up:"
    echo -e "  - the labelvier block in $vibe_agents_md (not the file itself)"
    echo -e "  - $vibe_labelvier_dir/LARAVEL.md"
    echo -e "  - the skill links in $vibe_dir/skills (not the skills they point at)"
    echo -e "  - rtk's Vibe hook and prompt via ${__bold}rtk init -g --agent vibe --uninstall${__reset}, if rtk is installed"
    echo -e "  - the caveman skills for Vibe and their always-on block in $vibe_agents_md, if installed"

    echo
    local answer
    read -p "Continue? [y/N] " answer
    case "$answer" in
      [yY]*) ;;
      *) echo "Aborted."; exit 1 ;;
    esac

    if [ -n "$(_vibe_installed_version)" ]; then
      _strip_vibe_block
      echo -e "${__green}Removed${__reset} the labelvier block from $vibe_agents_md (backup: $vibe_agents_md.bak)"
    fi

    if [ -f "$vibe_labelvier_dir/LARAVEL.md" ]; then
      rm -f "$vibe_labelvier_dir/LARAVEL.md"
      echo -e "${__green}Removed${__reset} $vibe_labelvier_dir/LARAVEL.md"
    fi
    rmdir "$vibe_labelvier_dir" 2>/dev/null || true

    _unlink_vibe_skills
    _remove_vibe_caveman

    if type -P rtk >/dev/null 2>&1; then
      rtk init -g --agent vibe --uninstall --auto-patch \
        || echo -e "${__red}rtk init -g --agent vibe --uninstall failed.${__reset} Run it yourself."
    fi

    echo
    echo -e "${__bold}Done.${__reset} Restart your Vibe session to pick up the changes."
  }

  # ---------------------------------------------------------------------------
  # @function basecamp
  # @description Installs the Basecamp CLI and its Claude Code plugin. Subcommands: install, uninstall.
  # ---------------------------------------------------------------------------
  function basecamp() {
    case "$1" in
      install|uninstall)
        if [[ "$2" == "--help" ]]; then
          _basecamp_subcommand_description "$1"
          return
        fi
        "_basecamp_$1" "${@:2}"
        ;;
      ""|-*)
        # No subcommand, or it looks like a flag (e.g. a bare `--help`).
        _basecamp_documentation
        ;;
      *)
        # A subcommand name was typed but it doesn't exist.
        echo -e "${__red}✗${__reset} Unknown command: ${__bold}$1${__reset}"
        echo
        _basecamp_documentation
        return 1
        ;;
    esac
  }

  # Second-level subcommand descriptions, hand-written for the same reason as
  # the claude ones: _echo_documentation only reads the flat "# @function"
  # list of this file, which belongs to `labelvier ai`.
  function _basecamp_subcommand_description() {
    case "$1" in
      install) echo -e "${__bold}install${__reset} - Installs the Basecamp CLI (and, through its own setup, the Claude Code plugin)" ;;
      uninstall) echo -e "${__bold}uninstall${__reset} - Removes the Basecamp CLI, your login and the Claude Code plugin (asks for confirmation)" ;;
      *) echo -e "${__bold}$1${__reset}" ;;
    esac
  }

  function _basecamp_documentation() {
    echo -e "${__bold}labelvier ai basecamp${__reset} — Basecamp CLI setup for Label Vier projects."
    echo
    echo -e "${__bold}Available functions:${__reset}"
    echo -e "  $(_basecamp_subcommand_description install)"
    echo -e "  $(_basecamp_subcommand_description uninstall)"
    echo
    echo -e "Run ${__blue}labelvier ai check${__reset} for status."
  }

  # True (0) if the Basecamp plugin for Claude Code is installed and enabled.
  # The Basecamp installer wires this up itself via `basecamp setup agents`.
  function _basecamp_plugin_installed() {
    type -P claude >/dev/null 2>&1 || return 1
    type -P jq >/dev/null 2>&1 || return 1
    _claude_cli plugin list --json 2>/dev/null | jq -e '.[] | select(.id == "basecamp@37signals" and .enabled == true)' >/dev/null 2>&1
  }

  # Installs the Basecamp CLI. Safe to re-run: skips when already installed.
  function _basecamp_install() {
    if type -P basecamp >/dev/null 2>&1; then
      echo -e "${__green}✓${__reset} basecamp is already installed."
      return 0
    fi

    echo "Installing the Basecamp CLI..."
    curl -fsSL https://basecamp.com/install-cli | bash

    if type -P basecamp >/dev/null 2>&1; then
      echo -e "${__green}Installed${__reset} basecamp"
    else
      echo -e "${__red}basecamp is still not on your PATH after installing.${__reset} Open a new shell and try again."
      exit 1
    fi
  }

  # Inverse of _basecamp_install: drops the binary, the login and the Claude
  # Code plugin its setup installed.
  function _basecamp_uninstall() {
    # `type -P` searches PATH only — `command -v` would match the shell
    # function of the same name defined right above.
    local binary
    binary=$(type -P basecamp)

    echo -e "${__red}${__bold}Warning:${__reset} this removes everything ${__bold}labelvier ai basecamp install${__reset} sets up:"
    if [ -n "$binary" ]; then
      echo -e "  - the basecamp binary at $binary"
    else
      echo -e "  - the basecamp binary ${__blue}(not on your PATH, nothing to remove)${__reset}"
    fi
    echo -e "  - your Basecamp login: it is logged out and $basecamp_config_dir is deleted"
    echo -e "  - the cache in $basecamp_cache_dir"
    echo -e "  - the Basecamp plugin for Claude Code, if installed"

    echo
    local answer
    read -p "Continue? [y/N] " answer
    case "$answer" in
      [yY]*) ;;
      *) echo "Aborted."; exit 1 ;;
    esac

    # Log out first, while the binary is still there — that revokes the token
    # with Basecamp instead of only orphaning it on disk.
    if [ -n "$binary" ]; then
      command basecamp logout >/dev/null 2>&1 \
        && echo -e "${__green}Logged out${__reset} of Basecamp" \
        || echo "Skipping logout: no active Basecamp session."
    fi

    if _basecamp_plugin_installed; then
      _claude_cli plugin uninstall basecamp@37signals -y
      echo -e "${__green}Removed${__reset} the Basecamp plugin for Claude Code"
    fi

    if [ -n "$binary" ]; then
      rm -f "$binary"
      echo -e "${__green}Removed${__reset} $binary"
    fi

    local dir
    for dir in "$basecamp_config_dir" "$basecamp_cache_dir"; do
      if [ -d "$dir" ]; then
        rm -rf "$dir"
        echo -e "${__green}Removed${__reset} $dir"
      fi
    done

    echo
    echo -e "${__bold}Done.${__reset} Restart your Claude Code session to pick up the changes."
  }

  # ---------------------------------------------------------------------------
  # @function check
  # @description Checks basecamp, npm, fa, toon, rtk, the caveman plugin, the timesheet, dashboard and GTM skills, the Claude Code config and, when present, the Mistral Vibe config.
  # ---------------------------------------------------------------------------
  function check() {
    local output
    output=$(_run_checks)
    echo "$output"

    # Walk the user to `ai update` instead of leaving them with a list of red crosses.
    # No terminal (launchd, pipe) = no question.
    if echo "$output" | grep -q '✗' && [ -t 0 ] && [ -t 1 ]; then
      echo
      local answer
      read -p "Some checks failed. Run 'labelvier ai update' now to fix them? [Y/n] " answer
      case "$answer" in
        [nN]*) ;;
        *) update ;;
      esac
    fi
  }

  # The checks themselves, without the follow-up question (used by check and update).
  function _run_checks() {
    if type -P basecamp >/dev/null 2>&1; then
      echo -e "${__green}✓${__reset} basecamp"
    else
      echo -e "${__red}✗${__reset} basecamp ${__red}(missing, run: labelvier ai basecamp install)${__reset}"
    fi

    if _basecamp_plugin_installed; then
      echo -e "${__green}✓${__reset} basecamp plugin for Claude Code"
    else
      echo -e "${__red}✗${__reset} basecamp plugin for Claude Code ${__red}(missing, run: labelvier ai basecamp install)${__reset}"
    fi

    if type -P npm >/dev/null 2>&1 || { _load_nvm >/dev/null 2>&1 && type -P npm >/dev/null 2>&1; }; then
      echo -e "${__green}✓${__reset} npm"
    else
      echo -e "${__red}✗${__reset} npm ${__red}(missing, run: labelvier setup tools)${__reset}"
    fi

    if type -P fa >/dev/null 2>&1; then
      echo -e "${__green}✓${__reset} fa (Font Awesome CLI)"
    else
      # Optional (install asks [y/N]), so no ✗: that would make the daily auto-update nag about it.
      echo -e "- fa (Font Awesome CLI) (optional, not installed; labelvier ai claude install offers it)"
    fi

    if type -P toon >/dev/null 2>&1; then
      echo -e "${__green}✓${__reset} toon"
    else
      echo -e "${__red}✗${__reset} toon ${__red}(missing, run: labelvier ai claude install)${__reset}"
    fi

    if type -P rtk >/dev/null 2>&1; then
      echo -e "${__green}✓${__reset} rtk"
    else
      echo -e "${__red}✗${__reset} rtk ${__red}(missing, run: labelvier ai claude install)${__reset}"
    fi

    # Ask rtk itself whether it's fully wired into Claude Code (RTK.md, hook,
    # @RTK.md import) instead of re-implementing its own checks here.
    if type -P rtk >/dev/null 2>&1; then
      local rtk_status
      rtk_status=$(rtk init -g --dry-run 2>&1)
      if echo "$rtk_status" | grep -q '^\[dry-run\] would'; then
        echo -e "${__red}✗${__reset} rtk not fully wired into Claude Code ${__red}(run: labelvier ai claude install)${__reset}"
        echo "$rtk_status" | grep '^\[dry-run\] would' | sed 's/^/    /'
      else
        echo -e "${__green}✓${__reset} rtk wired into Claude Code"
      fi
    fi

    # Clickable notifications from the automatic update (macOS only).
    # -diagnose reports the permission without showing a notification.
    if [ "$(uname)" = "Darwin" ]; then
      if ! type -P terminal-notifier >/dev/null 2>&1; then
        echo -e "${__red}✗${__reset} terminal-notifier ${__red}(missing, run: labelvier core notifications)${__reset}"
      else
        local notification_status
        notification_status=$(terminal-notifier -diagnose 2>/dev/null | sed -n 's/^ *authorization *//p')
        if [ "$notification_status" = "authorized" ]; then
          echo -e "${__green}✓${__reset} terminal-notifier (notifications allowed)"
        else
          echo -e "${__red}✗${__reset} terminal-notifier ${__red}(notifications not allowed: ${notification_status:-unknown}; run: labelvier core notifications)${__reset}"
        fi
      fi
    fi

    if _caveman_installed; then
      echo -e "${__green}✓${__reset} caveman plugin"
    else
      echo -e "${__red}✗${__reset} caveman plugin ${__red}(missing, run: labelvier ai claude install)${__reset}"
    fi

    local pair target template file_status old_version
    while IFS= read -r pair; do
      target="${pair%%:*}"
      template="${pair##*:}"
      file_status=$(_file_status "$target" "$template")
      old_version=$(_file_version "$target")
      case "$file_status" in
        ok) echo -e "${__green}✓${__reset} $target (version $(_file_version "$target"))" ;;
        outdated) echo -e "${__red}✗${__reset} $target ${__red}(outdated: installed ${old_version:-unversioned}, available $(_file_version "$template"); run: labelvier ai claude install)${__reset}" ;;
        *) echo -e "${__red}✗${__reset} $target ${__red}(missing, run: labelvier ai claude install)${__reset}" ;;
      esac
    done < <(_claude_files)

    if [ -f "$claude_md" ]; then
      echo -e "${__green}✓${__reset} $claude_md"
      local snippet_installed
      snippet_installed=$(_snippet_version)
      if [ -z "$snippet_installed" ]; then
        echo -e "${__red}✗${__reset} labelvier snippet in $claude_md ${__red}(missing or unversioned, run: labelvier ai claude install)${__reset}"
      elif [ "$snippet_installed" != "$snippet_version" ]; then
        echo -e "${__red}✗${__reset} labelvier snippet in $claude_md ${__red}(outdated: installed $snippet_installed, available $snippet_version; run: labelvier ai claude install)${__reset}"
      else
        echo -e "${__green}✓${__reset} labelvier snippet in $claude_md (version $snippet_installed)"
      fi
    else
      echo -e "${__red}✗${__reset} $claude_md ${__red}(missing, run: labelvier ai claude install)${__reset}"
    fi

    if ! _skill_installed; then
      echo -e "${__red}✗${__reset} $skill_dir (timesheet skill) ${__red}(missing or incomplete, run: labelvier ai claude install)${__reset}"
    elif ! _skill_current; then
      echo -e "${__red}✗${__reset} $skill_dir (timesheet skill) ${__red}(outdated: installed $(_file_version "$skill_dir/SKILL.md"), available $(_file_version "$skill_tpl_dir/SKILL.md.tpl"); run: labelvier ai claude install)${__reset}"
    else
      echo -e "${__green}✓${__reset} $skill_dir (timesheet skill, version $(_file_version "$skill_dir/SKILL.md"))"
    fi

    if [ -f "$claude_dir/.env" ] && grep -q '^TIMESHEET_API_TOKEN=.' "$claude_dir/.env"; then
      echo -e "${__green}✓${__reset} TIMESHEET_API_TOKEN set"
    else
      echo -e "${__red}✗${__reset} TIMESHEET_API_TOKEN ${__red}(not set in $claude_dir/.env, run: labelvier ai claude install)${__reset}"
    fi

    local dashboard_status
    dashboard_status=$(_file_status "$dashboard_skill_dir/SKILL.md" "$dashboard_skill_tpl")
    if [ "$dashboard_status" = "missing" ]; then
      # Optional: not installed is fine, so no ✗ and no "run:" hint for update.
      echo -e "- $dashboard_skill_dir (dashboard skill, optional, not installed)"
    elif [ "$dashboard_status" = "outdated" ]; then
      echo -e "${__red}✗${__reset} $dashboard_skill_dir (dashboard skill) ${__red}(outdated: installed $(_file_version "$dashboard_skill_dir/SKILL.md"), available $(_file_version "$dashboard_skill_tpl"); run: labelvier ai claude install)${__reset}"
    else
      echo -e "${__green}✓${__reset} $dashboard_skill_dir (dashboard skill, version $(_file_version "$dashboard_skill_dir/SKILL.md"))"
    fi

    local gtm_status
    gtm_status=$(_file_status "$gtm_skill_dir/SKILL.md" "$gtm_skill_tpl_dir/SKILL.md.tpl")
    if [ "$gtm_status" = "missing" ]; then
      echo -e "- $gtm_skill_dir (GTM skill, optional, not installed)"
    elif [ "$gtm_status" = "outdated" ]; then
      echo -e "${__red}✗${__reset} $gtm_skill_dir (GTM skill) ${__red}(outdated: installed $(_file_version "$gtm_skill_dir/SKILL.md"), available $(_file_version "$gtm_skill_tpl_dir/SKILL.md.tpl"); run: labelvier ai claude install)${__reset}"
    else
      echo -e "${__green}✓${__reset} $gtm_skill_dir (GTM skill, version $(_file_version "$gtm_skill_dir/SKILL.md"))"
    fi

    if [ "$dashboard_status" != "missing" ]; then
      if [ -f "$claude_dir/.env" ] && grep -q '^LV_DASHBOARD_API_KEY=.' "$claude_dir/.env"; then
        echo -e "${__green}✓${__reset} LV_DASHBOARD_API_KEY set"
      else
        echo -e "${__red}✗${__reset} LV_DASHBOARD_API_KEY ${__red}(not set in $claude_dir/.env, run: labelvier ai claude install)${__reset}"
      fi
    fi

    if _hook_registered; then
      echo -e "${__green}✓${__reset} $hook_path (toon hook, registered)"
    elif [ -f "$hook_path" ]; then
      echo -e "${__red}✗${__reset} $hook_path exists but is not registered in $settings_file ${__red}(run: labelvier ai claude install)${__reset}"
    else
      echo -e "${__red}✗${__reset} $hook_path (toon hook) ${__red}(missing, run: labelvier ai claude install)${__reset}"
    fi

    _run_vibe_checks
  }

  # Mistral Vibe is optional: only checked when it is on this machine, so
  # colleagues without it get no ✗ (and no nagging from the daily update).
  function _run_vibe_checks() {
    if ! _vibe_present; then
      echo -e "- Mistral Vibe (optional, not installed)"
      return 0
    fi

    local installed wanted
    installed=$(_vibe_installed_version)
    wanted=$(_vibe_block_version)
    if [ -z "$installed" ]; then
      echo -e "${__red}✗${__reset} labelvier block in $vibe_agents_md ${__red}(missing, run: labelvier ai mistral install)${__reset}"
    elif [ "$installed" != "$wanted" ]; then
      echo -e "${__red}✗${__reset} labelvier block in $vibe_agents_md ${__red}(outdated: installed $installed, available $wanted; run: labelvier ai mistral install)${__reset}"
    else
      echo -e "${__green}✓${__reset} labelvier block in $vibe_agents_md (version $installed)"
    fi

    local target="$vibe_labelvier_dir/LARAVEL.md" template="$claude_tpl_dir/labelvier/LARAVEL.md.tpl"
    case "$(_file_status "$target" "$template")" in
      ok) echo -e "${__green}✓${__reset} $target (version $(_file_version "$target"))" ;;
      outdated) echo -e "${__red}✗${__reset} $target ${__red}(outdated: installed $(_file_version "$target"), available $(_file_version "$template"); run: labelvier ai mistral install)${__reset}" ;;
      *) echo -e "${__red}✗${__reset} $target ${__red}(missing, run: labelvier ai mistral install)${__reset}" ;;
    esac
    local entry name source kind link
    while IFS= read -r entry; do
      name="${entry%%:*}"
      kind="${entry##*:}"
      source="${entry#*:}"
      source="${source%:*}"
      link="$vibe_dir/skills/$name"
      if _is_link_to "$link" "$source" && [ -f "$link/SKILL.md" ]; then
        echo -e "${__green}✓${__reset} $link ($name skill for Vibe)"
      elif [ "$kind" = "optional" ] && [ ! -f "$source/SKILL.md" ]; then
        # Not installed for Claude Code either: nothing to link, no ✗.
        echo -e "- $link ($name skill for Vibe, optional, not installed)"
      else
        echo -e "${__red}✗${__reset} $link ($name skill for Vibe) ${__red}(missing, run: labelvier ai mistral install)${__reset}"
      fi
    done < <(_vibe_skill_links)

    if type -P rtk >/dev/null 2>&1; then
      if _vibe_rtk_wired; then
        echo -e "${__green}✓${__reset} rtk wired into Vibe"
      else
        echo -e "${__red}✗${__reset} rtk not fully wired into Vibe ${__red}(run: labelvier ai mistral install)${__reset}"
      fi
    fi

    if ! _vibe_caveman_installed; then
      echo -e "${__red}✗${__reset} caveman skills for Vibe ${__red}(missing, run: labelvier ai mistral install)${__reset}"
    elif ! _vibe_caveman_active; then
      echo -e "${__red}✗${__reset} caveman not always on in $vibe_agents_md ${__red}(missing or outdated, run: labelvier ai mistral install)${__reset}"
    else
      echo -e "${__green}✓${__reset} caveman skills for Vibe (always on)"
    fi
  }

  # ---------------------------------------------------------------------------
  # @function update
  # @description Runs the checks and offers to apply each suggested fix, one [Y/n] at a time.
  # ---------------------------------------------------------------------------
  function update() {
    local cli="$current_dir/../labelvier"
    local output
    output=$(_run_checks)

    if ! echo "$output" | grep -q '✗'; then
      echo "$output"
      echo
      echo -e "${__green}Everything is up to date.${__reset}"
      _offer_auto_update
      return 0
    fi

    echo "$output"
    echo

    # Suggested actions are printed as "run: labelvier ai ..." — collect the
    # unique ones (several failed checks often point at the same command).
    local actions
    actions=$(echo "$output" | sed 's/\x1b\[[0-9;]*m//g' | grep -o 'run: labelvier [a-z ]*' | sed 's/^run: //; s/ *$//' | awk '!seen[$0]++')

    if [ -z "$actions" ]; then
      echo "Nothing I can fix automatically, see the list above."
      _offer_auto_update
      return 1
    fi

    echo -e "${__bold}Suggested fixes:${__reset} (nothing changes without your yes)"
    local action
    # Read the actions on fd 3, so stdin stays the user's terminal: the fix
    # has prompts of its own (tokens, optional tools). Redirecting it from
    # /dev/tty instead breaks 'claude' (Bun: "EINVAL: invalid argument, kqueue").
    while IFS= read -r action <&3; do
      # No terminal to answer on (cron, launchd, pipe)? _confirm treats that as "no".
      _confirm "  Run '$action'?"
      case $? in
        0) "$cli" ${action#labelvier } ;;
        1) echo "  Skipped." ;;
      esac
    done 3<<< "$actions"

    echo
    echo "Checking again..."
    _run_checks | grep '✗' || echo -e "${__green}All checks passed.${__reset}"
    _offer_auto_update
  }

  # Asks (once per run, only when there is a terminal and macOS) whether to
  # turn on the daily automatic update. Skipped when it is already enabled.
  function _offer_auto_update() {
    [ "$(uname)" = "Darwin" ] || return 0
    [ -f "$HOME/Library/LaunchAgents/nl.labelvier.cli-update.plist" ] && return 0
    echo
    _confirm "Want the CLI to update itself automatically once a day?"
    case $? in
      0) "$current_dir/../labelvier" core update --enable-auto ;;
      1) echo "  Ok, turn it on later with: labelvier core update --enable-auto" ;;
    esac
  }

  main "$@"
)
