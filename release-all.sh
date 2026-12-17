#!/usr/bin/env bash
# release-all.sh — one command to release AadOS (same look and menu as ~/Projects/ajwp/release-all.sh).
#
#   1. Works out what changed since the last OpenShift deploy and the last published IPA, and shows it in one table.
#   2. Asks one numbered question (bump + release / no bump / choose / stop). Nothing changes before you answer.
#   3. Checks the logins it needs, bumps once (bin/bump.sh), then runs unattended, both at the same time:
#        OpenShift (web/API)  ./bin/oc-deploy.sh
#        Mobile app           ./bin/build-ipa.sh   (altstore.json + rolling GitHub release "ios-latest")
#   4. Ends with a summary box. Full output is only in the logs; a failure shows its error and its log.
#
# Usage:
#   ./release-all.sh                 table, then ask
#   ./release-all.sh --status        the table and the changed files; releases nothing (--dry-run works too)
#   ./release-all.sh --yes           catch up or bump patch and release, no question
#   ./release-all.sh --bump minor    explicit patch|minor|major, no question
#   ./release-all.sh -nb             no version bump, no question (--no-bump works too)
#   ./release-all.sh --web           release OpenShift even if unchanged   (--no-web skips it)
#   ./release-all.sh --mobile        release the IPA even if unchanged     (--no-mobile skips it)
#   ./release-all.sh --local-first   deploy, build a local test IPA, wait while you install it, then publish
#   ./release-all.sh --mark-live     only move the openshift-live tag to HEAD (you deployed outside this script)
#   ./release-all.sh --help
#
# Default for pending edits: match the current version when releasing only the
# older surface. Otherwise bump patch. --bump overrides the catch-up rule.
# Rules: ../aados-rules (clone of the private repository in Settings → GitHub) is cloned or pulled first, so rules.json
# on this Mac is current. It stays outside this public repository. Elsewhere: AADOS_RULES_DIR=/path
# Logs: build/release/<timestamp>/

# What counts as changed: commits since the marker tag plus uncommitted files.
#   OpenShift: tag "openshift-live", moved by this script after a successful deploy.
#   Mobile:    tag "ios-latest", moved by build-ipa.sh when it publishes.
# Surfaces (AGENTS.md): see surface_of below. No marker yet counts as changed.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT" || exit 1

LIVE_TAG='openshift-live'
IPA_TAG='ios-latest'
SITE='https://os.aadnanda.com'
RULES_DIR="${AADOS_RULES_DIR:-$ROOT/../aados-rules}"
LOGS="$ROOT/build/release/$(date +%Y%m%d-%H%M%S)"

# ── look ────────────────────────────────────────────────────────────────────────

# Colours only on a terminal.
if [[ -t 1 ]]; then
  B=$'\033[1m' D=$'\033[90m' R=$'\033[1;31m' G=$'\033[1;32m' Y=$'\033[1;33m' C=$'\033[36m' H=$'\033[1;34m' N=$'\033[0m'
else B='' D='' R='' G='' Y='' C='' H='' N=''; fi
COLS="${COLUMNS:-$(tput cols 2>/dev/null || echo 100)}"
[[ "$COLS" =~ ^[0-9]+$ ]] || COLS=100

# Pad and clip by characters, not bytes (✓, → and … are multi-byte), before colouring.
pad()   { local n=$(( $2 - ${#1} )); printf '%s%*s' "$1" $(( n > 0 ? n : 0 )) ''; }
clip()  { if (( ${#1} > $2 )); then printf '%s…' "${1:0:$(( $2 - 1 ))}"; else printf '%s' "$1"; fi; }
rule()  { printf '%*s' "$1" '' | sed 's/ /─/g'; }
secs()  { if (( $1 >= 60 )); then echo "$(( $1 / 60 ))m $(( $1 % 60 ))s"; else echo "$1s"; fi; }
plural(){ if [[ "$1" == 1 ]]; then echo "1 $2"; else echo "$1 $2s"; fi; }
note()  { printf '  %s⚠%s %s\n' "$Y" "$N" "$*"; }

# box COLOUR TITLE "g|text" "r|text" "y|text" "d|text" "n|text" … → rounded box sized to its longest line.
box() {
  local col="$1" title="$2" l t c w max=$(( COLS > 40 ? COLS - 6 : 74 )); shift 2
  w=${#title}
  for l in "$@"; do t="${l#?|}"; (( ${#t} > w )) && w=${#t}; done
  (( w > max )) && w=$max
  printf '\n%s╭%s╮%s\n' "$col" "$(rule $((w + 2)))" "$N"
  printf '%s│%s %s%s %s│%s\n' "$col" "$N" "$col$(pad "$title" "$w")" "$N" "$col" "$N"
  printf '%s├%s┤%s\n' "$col" "$(rule $((w + 2)))" "$N"
  for l in "$@"; do
    t="$(clip "${l#?|}" "$w")"
    case "$l" in g\|*) c="$G" ;; r\|*) c="$R" ;; y\|*) c="$Y" ;; d\|*) c="$D" ;; *) c='' ;; esac
    printf '%s│%s %s%s%s %s│%s\n' "$col" "$N" "$c" "$(pad "$t" "$w")" "$N" "$col" "$N"
  done
  printf '%s╰%s╯%s\n\n' "$col" "$(rule $((w + 2)))" "$N"
}
stop() { box "$R" "✗ STOPPED — NOTHING RELEASED" "$@"; exit 1; }
usage() { sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'; }

# ── options ─────────────────────────────────────────────────────────────────────

STATUS=false YES=false LOCAL_FIRST=false MARK_ONLY=false BUMP='' # BUMP: patch|minor|major|none, '' = ask
FORCE=(false false) SKIP=(false false)                          # 0 = OpenShift, 1 = mobile
while [[ $# -gt 0 ]]; do
  case "$1" in
    --status|--dry-run) STATUS=true ;;
    --yes|-y) YES=true ;;
    --bump) BUMP="${2:-}"; [[ "$BUMP" =~ ^(patch|minor|major)$ ]] || stop 'r|--bump must be patch, minor or major.'; shift ;;
    -nb|--no-bump) BUMP=none ;;
    --web) FORCE[0]=true ;;
    --mobile) FORCE[1]=true ;;
    --no-web) SKIP[0]=true ;;
    --no-mobile) SKIP[1]=true ;;
    --local-first) LOCAL_FIRST=true ;;
    --mark-live) MARK_ONLY=true ;;
    -h|--help) usage; exit 0 ;;
    *) stop "r|Unknown option: $1" 'd|See ./release-all.sh --help' ;;
  esac
  shift
done

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || stop 'r|This is not a git repository.'

# mark_live COMMIT → move the marker here and on GitHub; non-zero when GitHub did not get it.
mark_live() { git tag -f "$LIVE_TAG" "$1" >/dev/null && git push -f origin "refs/tags/$LIVE_TAG" >/dev/null 2>&1; }
if [[ "$MARK_ONLY" == true ]]; then
  if mark_live HEAD; then printf '  %s✓%s %s is marked as live on OpenShift.\n' "$G" "$N" "$(git rev-parse --short HEAD)"; exit 0; fi
  note "Could not push the $LIVE_TAG tag to GitHub."; exit 1
fi

# ── what changed ────────────────────────────────────────────────────────────────

# Latest markers from GitHub; offline or slow, the local tags are used.
for t in "$LIVE_TAG" "$IPA_TAG"; do
  GIT_TERMINAL_PROMPT=0 perl -e 'alarm shift; exec @ARGV or exit 127' 20 \
    git fetch --quiet --force origin "refs/tags/$t:refs/tags/$t" </dev/null >/dev/null 2>&1 || true
done

# Newer Parsing Logic and Statuses from GitHub. Never stops a release: the app keeps its own copy and syncs by itself.
pull_rules() { # → one line for under the table
  local before after url heads
  if [[ ! -e "$RULES_DIR/.git" ]]; then
    [[ -e "$RULES_DIR" ]] && { note "Rules not cloned: $RULES_DIR exists and is not a git clone"; return 0; }
    url="$(git remote get-url origin 2>/dev/null)"; url="${url%/*}/aados-rules.git"   # beside AadOS on GitHub
    if ! heads="$(GIT_TERMINAL_PROMPT=0 perl -e 'alarm shift; exec @ARGV or exit 127' 20 git ls-remote --heads "$url" </dev/null 2>/dev/null)"; then
      note "Rules not cloned: no access to $url"
    elif [[ -z "$heads" ]]; then note 'Rules repository is empty: connect it in AadOS, Settings → GitHub'
    elif GIT_TERMINAL_PROMPT=0 perl -e 'alarm shift; exec @ARGV or exit 127' 60 git clone --quiet "$url" "$RULES_DIR" </dev/null >/dev/null 2>&1; then
      printf '  %s✓%s Rules cloned from GitHub · %s\n' "$G" "$N" "$RULES_DIR"
    else note "Rules not cloned. Check: git clone $url $RULES_DIR"; fi
    return 0
  fi
  before="$(git -C "$RULES_DIR" rev-parse HEAD 2>/dev/null)"
  if ! GIT_TERMINAL_PROMPT=0 perl -e 'alarm shift; exec @ARGV or exit 127' 20 \
    git -C "$RULES_DIR" pull --quiet --ff-only </dev/null >/dev/null 2>&1; then
    note "Rules not updated from GitHub. Check: git -C $RULES_DIR pull"; return 0
  fi
  after="$(git -C "$RULES_DIR" rev-parse HEAD 2>/dev/null)"
  if [[ -n "$(git -C "$RULES_DIR" status --porcelain 2>/dev/null)" || "$(git -C "$RULES_DIR" rev-list --count '@{u}..HEAD' 2>/dev/null || echo 0)" != 0 ]]; then
    note "Rules changed on this Mac and not in GitHub yet: commit and push in $RULES_DIR"
  elif [[ "$before" != "$after" ]]; then printf '  %s✓%s Rules updated from GitHub · %s\n' "$G" "$N" "$(clip "$(git -C "$RULES_DIR" log -1 --format=%s)" $(( COLS > 60 ? COLS - 34 : 40 )))"
  else printf '  %s✓ Rules up to date%s\n' "$D" "$N"; fi
}
RULES_LINE="$(pull_rules)"

surface_of() { # PATH → web | mobile | zillow | none | other
  case "$1" in
    apps/mobile/*) echo mobile ;;
    apps/web/*|apps/api/*|openshift/*|charts/*) echo web ;;
    apps/zillow-helper/*) echo zillow ;;
    docs/*|*.md|bin/*|VERSION|altstore.json|.github/*|compose.yaml|.env.example|.editorconfig|.gitignore|.DS_Store|*/.DS_Store|build/*|release-all.sh) echo none ;;
    *) echo other ;;
  esac
}
changed_since() { # TAG → paths changed in commits since TAG plus uncommitted ones
  { git diff --name-only "$1" HEAD 2>/dev/null
    git status --porcelain --untracked-files=all | sed -E 's/^.{3}//; s/^.* -> //'
  } | sed '/^$/d' | sort -u
}
only() { local f; while IFS= read -r f; do [[ "$(surface_of "$f")" == "$1" ]] && echo "$f"; done; return 0; }
version_at() { git show "$1:VERSION" 2>/dev/null | tr -d '[:space:]'; }
next_version() { # PART → VERSION after that bump
  local a b c; IFS=. read -r a b c <<< "$VERSION"
  case "$1" in major) echo "$((a + 1)).0.0" ;; minor) echo "$a.$((b + 1)).0" ;; patch) echo "$a.$b.$((c + 1))" ;; *) echo "$VERSION" ;; esac
}

VERSION="$(tr -d '[:space:]' < VERSION)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || stop "r|VERSION is not valid: '$VERSION'"
DIRTY=false; [[ -n "$(git status --porcelain --untracked-files=normal)" ]] && DIRTY=true
# bump.sh only has something to do when there are uncommitted changes; committed work is released at its own version.
# Re-evaluate after "Choose one by one". Reuse VERSION only if the other
# surface has already shipped it and the selected marker is strictly older.
default_bump() {
  local selected other a b c x y z
  if [[ "${DO[0]}" == true && "${DO[1]}" == false ]]; then selected=0; other=1
  elif [[ "${DO[1]}" == true && "${DO[0]}" == false ]]; then selected=1; other=0
  else echo patch; return; fi
  if [[ "${OLD[$other]}" == "$VERSION" && "${OLD[$selected]}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    IFS=. read -r a b c <<< "${OLD[$selected]}"
    IFS=. read -r x y z <<< "$VERSION"
    if (( 10#$a < 10#$x || (10#$a == 10#$x && (10#$b < 10#$y || (10#$b == 10#$y && 10#$c < 10#$z))) )); then
      echo none; return
    fi
  fi
  echo patch
}
target_version() { if [[ "$DIRTY" == true ]]; then next_version "${BUMP:-$(default_bump)}"; else echo "$VERSION"; fi; }

NAME=('OpenShift' 'Mobile app') TAGS=("$LIVE_TAG" "$IPA_TAG") WANT=(web mobile) JOB=(oc-deploy build-ipa)
OLD=('' '') FILES=('' '') COUNT=(0 0) DO=(false false)
for i in 0 1; do
  if git rev-parse -q --verify "refs/tags/${TAGS[$i]}" >/dev/null; then
    OLD[$i]="$(version_at "${TAGS[$i]}")"
    FILES[$i]="$(changed_since "${TAGS[$i]}" | only "${WANT[$i]}")"
    COUNT[$i]="$(printf '%s' "${FILES[$i]}" | grep -c .)"
    (( COUNT[i] > 0 )) && DO[$i]=true
  else
    DO[$i]=true   # never released from here: release it, which sets the marker
  fi
  [[ "${FORCE[$i]}" == true ]] && DO[$i]=true
  [[ "${SKIP[$i]}" == true ]] && DO[$i]=false
done

# Another release of this project (this script or one of the two it runs)? Suspended ones (Ctrl+Z) do not count.
running_release() {
  local pid cmd
  for pid in $(pgrep -f 'release-all\.sh|bin/oc-deploy\.sh|bin/build-ipa\.sh' 2>/dev/null); do
    [[ "$pid" == "$$" || "$pid" == "$PPID" ]] && continue
    [[ "$(ps -o stat= -p "$pid" 2>/dev/null)" == T* ]] && continue
    cmd="$(ps -o command= -p "$pid" 2>/dev/null)"
    [[ "$cmd" =~ ^([^ ]*/)?bash\  ]] || continue
    [[ "$cmd" =~ --(status|dry-run|help) ]] && continue
    [[ "$(lsof -a -d cwd -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p' | head -1)" == "$ROOT" ]] && { echo "$pid"; return; }
  done
}
RUNNING="$(running_release)"

# ── table ───────────────────────────────────────────────────────────────────────

W=(14 20 12)
line() { printf '  %s%s%s%s%s%s%s%s\n' "$D" "$1" "$(rule $((W[0] + 2)))" "$2" "$(rule $((W[1] + 2)))" "$2" "$(rule $((W[2] + 2)))" "$3$N"; }
cell() { printf ' %s%s%s %s│%s' "$1" "$(pad "$2" "$3")" "$N" "$D" "$N"; }
row()  { printf '  %s│%s' "$D" "$N"; cell "$1" "$2" "${W[0]}"; cell "$3" "$4" "${W[1]}"; cell "$5" "$6" "${W[2]}"; echo; }

printf '\n%s━━%s %sAADOS RELEASE CHECK%s %s━━%s\n\n' "$H" "$N" "$B" "$N" "$H" "$N"
line '┌' '┬' '┐'
row "$H" PRODUCT "$H" VERSION "$H" STATUS
for i in 0 1; do
  line '├' '┼' '┤'
  old="${OLD[$i]:-new}" new="$(target_version)" arrow=''
  [[ "$old" != "$new" ]] && arrow="→$new"
  if [[ "${DO[$i]}" == true ]]; then row "$B" "▲ ${NAME[$i]}" "$C" "$old$arrow" "$Y" PENDING
  elif [[ "${SKIP[$i]}" == true && ${COUNT[$i]} -gt 0 ]]; then row "$B" "– ${NAME[$i]}" "$D" "$old" "$D" SKIPPED
  else row "$B" "✓ ${NAME[$i]}" "$D" "$old" "$G" 'UP TO DATE'; fi
done
line '└' '┴' '┘'

# Changes that ship nowhere by themselves, so they are not forgotten.
ALL="$( { changed_since "$LIVE_TAG"; changed_since "$IPA_TAG"; } | sort -u)"
OTHER="$(printf '%s\n' "$ALL" | sed '/^$/d' | only other)"
[[ -n "$(printf '%s\n' "$ALL" | only zillow)" ]] && note 'Zillow helper changed: reload the extension in the browser yourself.'
[[ -n "$OTHER" ]] && note "Not released by this script: $(clip "$(printf '%s' "$OTHER" | tr '\n' ' ')" $(( COLS > 60 ? COLS - 34 : 40 )))"
[[ -n "$RULES_LINE" ]] && printf '%s\n' "$RULES_LINE"
[[ -n "$RUNNING" ]] && note "A release is already running (pid $RUNNING)."
echo

if [[ "$STATUS" == true ]]; then
  for i in 0 1; do
    (( COUNT[i] == 0 )) && continue
    printf '  %s%s%s  %s%s changed%s\n' "$B" "${NAME[$i]}" "$N" "$D" "$(plural "${COUNT[$i]}" file)" "$N"
    printf '%s\n' "${FILES[$i]}" | head -15 | sed 's/^/    /'
    (( COUNT[i] > 15 )) && printf '    %s… and %s more%s\n' "$D" $(( COUNT[i] - 15 )) "$N"
    echo
  done
  exit 0
fi
if [[ -n "$RUNNING" ]]; then echo "  ${Y}Nothing new was started.${N} Wait for it to finish, then run this again."; echo; exit 3; fi
if [[ "${DO[0]}" != true && "${DO[1]}" != true ]]; then
  echo "  ${G}✓ Nothing to release.${N}  ${D}Release anyway: --web or --mobile${N}"; echo; exit 0
fi

# ── one question ────────────────────────────────────────────────────────────────

cancel() { echo "  Stopped. Nothing was changed."; exit 0; }
# pick MAX → the number typed (Enter = 1); end of input stops.
pick() {
  while :; do
    printf '  Choose [1-%s, Enter = 1]: ' "$1" >&2; read -r REPLY || { echo >&2; cancel; }
    REPLY="${REPLY:-1}"
    [[ "$REPLY" =~ ^[1-9]$ ]] && (( REPLY <= $1 )) && return
    echo "  Type a number from 1 to $1."
  done
}
ask() { # QUESTION DEFAULT(true|false) → status 0 for yes
  local hint='y/N' reply; [[ "$2" == true ]] && hint='Y/n'
  printf '  %s [%s] ' "$1" "$hint"; read -r reply || { echo; cancel; }
  if [[ -z "$reply" ]]; then [[ "$2" == true ]]; else [[ "$reply" =~ ^[Yy] ]]; fi
}
choose_each() {
  local i
  for i in 0 1; do if ask "Release ${NAME[$i]}?" "${DO[$i]}"; then DO[$i]=true; else DO[$i]=false; fi; done
  [[ "${DO[0]}" == true || "${DO[1]}" == true ]] || cancel
  [[ "$DIRTY" == true ]] || return 0
  if [[ "$(default_bump)" == none ]]; then
    echo "  1) Match $VERSION  [Enter]"; echo "  2) Patch  $(next_version patch)"; echo "  3) Minor  $(next_version minor)"; echo "  4) Major  $(next_version major)"
    pick 4; case "$REPLY" in 1) BUMP=none ;; 2) BUMP=patch ;; 3) BUMP=minor ;; 4) BUMP=major ;; esac
    return
  fi
  echo "  1) Patch  $(next_version patch)  [Enter]"; echo "  2) Minor  $(next_version minor)"; echo "  3) Major  $(next_version major)"; echo "  4) No bump"
  pick 4; case "$REPLY" in 1) BUMP=patch ;; 2) BUMP=minor ;; 3) BUMP=major ;; 4) BUMP=none ;; esac
}

if [[ -z "$BUMP" && "$YES" != true ]]; then
  echo "${B}What do you want to do?${N}"
  if [[ "$DIRTY" == true ]]; then
    if [[ "$(default_bump)" == none ]]; then
      echo "  1) Match ${B}$VERSION${N} and release  [Enter]"
      echo "  2) Choose one by one"
      echo "  3) Stop"
      pick 3
      case "$REPLY" in 1) BUMP=none ;; 2) choose_each ;; 3) cancel ;; esac
    else
      echo "  1) Bump to ${B}$(next_version patch)${N} and release  [Enter]"
      echo "  2) Release, no bump"
      echo "  3) Choose one by one"
      echo "  4) Stop"
      pick 4
      case "$REPLY" in 1) BUMP=patch ;; 2) BUMP=none ;; 3) choose_each ;; 4) cancel ;; esac
    fi
  else
    echo "  1) Release ${B}$VERSION${N}  [Enter]"
    echo "  2) Choose one by one"
    echo "  3) Stop"
    pick 3
    case "$REPLY" in 2) choose_each ;; 3) cancel ;; esac
  fi
fi
BUMP="${BUMP:-$(default_bump)}"

# ── logins and tools, before anything is committed ──────────────────────────────

PROBLEMS=()
if [[ "${DO[0]}" == true ]]; then
  if ! command -v oc >/dev/null; then PROBLEMS+=('r|The oc command is missing.')
  elif ! oc whoami >/dev/null 2>&1; then PROBLEMS+=('r|Not logged in to OpenShift.' 'n|  Run: oc login'); fi
fi
if [[ "${DO[1]}" == true ]]; then
  command -v flutter >/dev/null || PROBLEMS+=('r|The flutter command is missing.')
  if ! command -v gh >/dev/null; then PROBLEMS+=('r|The gh command (GitHub CLI) is missing.')
  elif ! gh auth status >/dev/null 2>&1; then PROBLEMS+=('r|Not logged in to GitHub.' 'n|  Run: gh auth login'); fi
fi
(( ${#PROBLEMS[@]} )) && stop "${PROBLEMS[@]}"

# ── run ─────────────────────────────────────────────────────────────────────────

mkdir -p "$LOGS"
STARTED=$SECONDS
echo
# The line that explains a failure: the script's own ERROR line, else the first thing that looks like one.
error_in() {
  local e; e="$(grep -E '^ERROR' "$1" 2>/dev/null | tail -1)"
  [[ -n "$e" ]] || e="$(grep -m1 -E 'rror:|Failed|failed|fatal:' "$1" 2>/dev/null)"
  [[ -n "$e" ]] || e="$(grep -v '^[[:space:]]*$' "$1" 2>/dev/null | tail -1)"
  printf '%s' "$e" | tr -d '\r' | sed $'s/\x1b\\[[0-9;?]*[A-Za-z]//g; s/^[[:space:]]*//; s/^ERROR: //'
}

# Bump once here, so both scripts see a clean tree and share one version.
if [[ "$DIRTY" == true ]]; then
  before="$(git rev-parse HEAD)"
  if ! ./bin/bump.sh --if-dirty "$BUMP" </dev/null >"$LOGS/bump.log" 2>&1; then
    lines=("r|$(error_in "$LOGS/bump.log")")
    [[ "$(git rev-parse HEAD)" != "$before" ]] && lines+=('y|It was committed on this Mac but may not be on GitHub.')
    stop "${lines[@]}" "d|log: ${LOGS#"$ROOT"/}/bump.log"
  fi
  VERSION="$(tr -d '[:space:]' < VERSION)"
  printf '  %s✓%s %s  %s\n' "$G" "$N" "$(pad 'Version' 10)" "$VERSION pushed to GitHub"
fi
DEPLOY_SHA="$(git rev-parse HEAD)"

PID=('' '') RC=('' '') TOOK=(0 0)
# Current step of a job, from the scripts' own progress lines (not the thousands of build lines around them).
step_of() {
  local s; s="$(grep -E '^(Building|Verifying|Cleaning up|Creating|AltStore manifest|GitHub)' "$1" 2>/dev/null | tail -1)"
  case "$s" in
    'Building native'*) s='building the app' ;;
    Building*-api*) s='building api' ;;
    Building*-web*) s='building web' ;;
    Verifying*) s='starting the new version' ;;
    'AltStore manifest'*|GitHub*) s='publishing' ;;
    *) s='preparing' ;;
  esac
  echo "$s"
}
show() { # INDEX → its status line
  local i="$1" n; n="$(pad "${NAME[$i]}" 10)"
  if [[ -z "${RC[$i]}" ]]; then printf '  %s⟳%s %s  %s%s%s' "$C" "$N" "$n" "$D" "$(step_of "$LOGS/${JOB[$i]}.log")" "$N"
  elif [[ "${RC[$i]}" == 0 ]]; then printf '  %s✓%s %s  %sdone%s %sin %s%s' "$G" "$N" "$n" "$G" "$N" "$D" "$(secs "${TOOK[$i]}")" "$N"
  else printf '  %s✗ %s  failed%s %safter %s%s' "$R" "$n" "$N" "$D" "$(secs "${TOOK[$i]}")" "$N"; fi
}
# run_jobs INDEX… [-- build-ipa arguments] → runs them at the same time, one live line each; sets RC and TOOK.
run_jobs() {
  local list=() i alive drawn=false t0=$SECONDS
  while [[ $# -gt 0 && "$1" != -- ]]; do list+=("$1"); shift; done
  [[ "${1:-}" == -- ]] && shift
  for i in "${list[@]}"; do
    RC[$i]=''
    if [[ $i == 0 ]]; then ./bin/oc-deploy.sh </dev/null >"$LOGS/${JOB[$i]}.log" 2>&1 &
    else ./bin/build-ipa.sh ${1+"$@"} </dev/null >"$LOGS/${JOB[$i]}.log" 2>&1 & fi
    PID[$i]=$!
  done
  while :; do
    alive=0
    for i in "${list[@]}"; do
      [[ -n "${RC[$i]}" ]] && continue
      if kill -0 "${PID[$i]}" 2>/dev/null; then alive=$((alive + 1)); continue; fi
      wait "${PID[$i]}"; RC[$i]=$?; TOOK[$i]=$((SECONDS - t0))
      [[ -t 1 ]] || { show "$i"; echo; }
    done
    if [[ -t 1 ]]; then
      [[ "$drawn" == true ]] && printf '\033[%dA' $(( ${#list[@]} + 1 ))
      for i in "${list[@]}"; do printf '\r\033[K%s\n' "$(show "$i")"; done
      printf '\r\033[K  %s%s elapsed%s\n' "$D" "$(secs $((SECONDS - STARTED)))" "$N"
      drawn=true
    fi
    (( alive == 0 )) && break
    sleep 2
  done
}
# Ctrl+C does not reach the two background scripts: say so instead of looking stopped.
trap 'printf "\n"; note "Stopped watching. What was already started keeps running; logs: $LOGS"; exit 130' INT

HELD=''
if [[ "$LOCAL_FIRST" == true && "${DO[1]}" == true ]]; then
  [[ "${DO[0]}" == true ]] && run_jobs 0
  if [[ "${DO[0]}" == true && "${RC[0]}" != 0 ]]; then
    HELD='not built, because OpenShift failed'
  else
    run_jobs 1 -- --local
    # The local build rewrites altstore.json; put it back so publishing starts clean and keeps the tested version.
    git checkout --quiet -- altstore.json
    if [[ "${RC[1]}" == 0 ]]; then
      printf '\n  %sInstall and test:%s build/ios/ipa/aados.ipa\n' "$B" "$N"
      HELD='not published (you stopped it)'
      printf '  It works, publish it? [Y/n] '
      if read -r reply && [[ ! "$reply" =~ ^[Nn] ]]; then
        if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then HELD='not published: files changed while you were testing'
        else HELD=''; echo; run_jobs 1; fi
      fi
    fi
  fi
else
  jobs=(); for i in 0 1; do [[ "${DO[$i]}" == true ]] && jobs+=("$i"); done
  run_jobs "${jobs[@]}"
fi
trap - INT

# ── summary ─────────────────────────────────────────────────────────────────────

OUT=() FAILED=0 RETRY=''
for i in 0 1; do
  log="$LOGS/${JOB[$i]}.log" n="$(pad "${NAME[$i]}" 10)"
  if [[ "${DO[$i]}" != true ]]; then OUT+=("d|– $n  not released this time"); continue; fi
  if [[ $i == 1 && -n "$HELD" ]]; then OUT+=("y|⚠ $n  $HELD"); RETRY="$RETRY --mobile"; continue; fi
  if [[ "${RC[$i]}" != 0 ]]; then
    FAILED=$((FAILED + 1))
    OUT+=("r|✗ $n  failed, still on ${OLD[$i]:-the previous version}" "r|    $(error_in "$log")" "d|    log: ${log#"$ROOT"/}")
    if [[ $i == 0 ]]; then RETRY="$RETRY --web"; else RETRY="$RETRY --mobile"; fi
    continue
  fi
  from=''; [[ -n "${OLD[$i]}" && "${OLD[$i]}" != "$VERSION" ]] && from="  (${OLD[$i]} → $VERSION)"
  OUT+=("g|✓ $n  is on $VERSION$from")
  if [[ $i == 0 ]]; then
    OUT+=("n|    $SITE")
    mark_live "$DEPLOY_SHA" || OUT+=("y|    Tag $LIVE_TAG did not reach GitHub. Run: ./release-all.sh --mark-live")
    # oc-deploy.sh prints a newly made password once, and here that is only in the log.
    grep -q 'shown once' "$log" 2>/dev/null && OUT+=('y|    A new login password was created. It is only in this log:' "y|    ${log#"$ROOT"/}")
  else
    OUT+=('n|    Refresh AadOS in AltStore on the phone')
  fi
done
[[ -n "$RETRY" && "$RETRY" != *--web* ]] && RETRY="$RETRY --no-web"
[[ -n "$RETRY" && "$RETRY" != *--mobile* ]] && RETRY="$RETRY --no-mobile"
[[ -n "$RETRY" ]] && OUT+=('n|' "y|When ready, run: ./release-all.sh$RETRY")
OUT+=('n|' "d|Total $(secs $((SECONDS - STARTED)))  ·  logs: ${LOGS#"$ROOT"/}")

if (( FAILED > 0 )); then box "$R" "✗ RELEASE FAILED" "${OUT[@]}"
elif [[ -n "$HELD" ]]; then box "$Y" "RELEASE NOT FINISHED" "${OUT[@]}"
else box "$G" "✓ RELEASE COMPLETE" "${OUT[@]}"; fi
exit "$FAILED"
