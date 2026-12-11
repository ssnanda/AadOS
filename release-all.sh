#!/usr/bin/env bash
# AadOS release: works out what changed since the last OpenShift deploy and the last published IPA, asks a few
# Enter-to-accept questions up front (version bump, deploy OpenShift?, publish IPA?), then runs unattended:
#
#   OpenShift (web/API)  ./bin/oc-deploy.sh   ┐ in parallel (cluster build vs. local Xcode build), one log each
#   Mobile publish       ./bin/build-ipa.sh   ┘ (altstore.json + rolling GitHub release "ios-latest")
#
# --local-first keeps the careful flow instead: deploy, then a local test IPA, a pause to install it, then publish.
#
# What counts as changed: commits since the marker tag plus uncommitted files.
#   OpenShift marker: tag "openshift-live", moved to HEAD by this script after a successful deploy.
#   Mobile marker:    tag "ios-latest", moved by build-ipa.sh when it publishes.
# Surfaces (AGENTS.md): apps/web, apps/api, openshift, charts → OpenShift; apps/mobile → IPA;
# docs, *.md, bin, VERSION, altstore.json, apps/zillow-helper, CI and local-only files → neither.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

LIVE_TAG='openshift-live'
IPA_TAG='ios-latest'

usage() {
  cat <<'USAGE'
Usage: ./release-all.sh [options]

Detects what needs rebuilding, asks up front (Enter accepts), then runs oc-deploy.sh and build-ipa.sh in parallel.

  --dry-run      Show what changed and what would run; change nothing
  --web          Force the OpenShift deployment
  --mobile       Force the IPA build
  --no-web       Skip OpenShift even if it changed
  --no-mobile    Skip the IPA even if it changed
  --local-first  Careful flow: deploy, local test IPA, pause to install it, then publish (sequential)
  --mark-live    Only move the openshift-live tag to HEAD (when you deployed outside this script)
  -h, --help     Show this help
USAGE
}

# Colours only on a terminal.
if [[ -t 1 ]]; then B=$'\033[1m' D=$'\033[2m' R=$'\033[31m' G=$'\033[32m' Y=$'\033[33m' C=$'\033[36m' N=$'\033[0m'; else B='' D='' R='' G='' Y='' C='' N=''; fi
STARTED=$SECONDS
HEAD_BEFORE="$(git rev-parse --short HEAD 2>/dev/null || echo '')"

# box COLOUR TITLE LINE… → a rounded rectangle, sized to the longest line.
box() {
  local colour="$1" title="$2" width=0 line; shift 2
  for line in "$title" "$@"; do (( ${#line} > width )) && width=${#line}; done
  local bar; bar="$(printf '%*s' $((width + 2)) '' | sed 's/ /─/g')"
  printf '\n%s╭%s╮%s\n' "$colour" "$bar" "$N"
  # Pad by characters, not bytes (printf %-*s miscounts ✓, —, → and other multi-byte characters).
  local pad; pad() { printf '%*s' $((width - ${#1})) ''; }
  printf '%s│%s %s%s%s%s %s│%s\n' "$colour" "$N" "$B$colour" "$title" "$N" "$(pad "$title")" "$colour" "$N"
  printf '%s├%s┤%s\n' "$colour" "$bar" "$N"
  for line in "$@"; do printf '%s│%s %s%s %s│%s\n' "$colour" "$N" "$line" "$(pad "$line")" "$colour" "$N"; done
  printf '%s╰%s╯%s\n\n' "$colour" "$bar" "$N"
}
elapsed() { local s=$((SECONDS - STARTED)); printf '%dm %02ds' $((s / 60)) $((s % 60)); }

# failed STEP HINT… → red box: what failed, what already happened (a bump/push is not undone), where to look.
failed() {
  local step="$1"; shift
  local now; now="$(git rev-parse --short HEAD 2>/dev/null || echo '')"
  local lines=("Step:     $step" "Version:  $(tr -d '[:space:]' < VERSION 2>/dev/null)")
  [[ -n "$now" && "$now" != "$HEAD_BEFORE" ]] && lines+=("Pushed:   $HEAD_BEFORE → $now (bump/commit already on GitHub)")
  lines+=("$@" "Time:     $(elapsed)")
  box "$R" "✗ RELEASE FAILED" "${lines[@]}"
  exit 1
}
fail() { box "$R" "✗ STOPPED" "$*"; exit 1; }
say() { printf '\n%s▶ %s%s\n' "$B$C" "$*" "$N"; }
# Running ./release-all.sh is the decision to release: prompts only pause between steps, and Enter means yes.
ask() { local reply; printf '%s [Y/n] ' "$1"; read -r reply; [[ ! "$reply" =~ ^[Nn]([Oo])?$ ]]; }

DRY=false FORCE_WEB=false FORCE_MOBILE=false NO_WEB=false NO_MOBILE=false LOCAL_FIRST=false MARK_ONLY=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=true ;;
    --web) FORCE_WEB=true ;;
    --mobile) FORCE_MOBILE=true ;;
    --no-web) NO_WEB=true ;;
    --no-mobile) NO_MOBILE=true ;;
    --local-first) LOCAL_FIRST=true ;;
    --mark-live) MARK_ONLY=true ;;
    -h|--help) usage; exit 0 ;;
    *) usage; fail "Unknown option: $arg" ;;
  esac
done

command -v git >/dev/null || fail 'git is required.'
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail 'Run this from the AadOS git repository.'

mark_live() {
  git tag -f "$LIVE_TAG" HEAD >/dev/null
  git push -f origin "refs/tags/$LIVE_TAG" >/dev/null 2>&1 || echo "WARNING: could not push tag $LIVE_TAG (it is set locally)."
  echo "Marked $(git rev-parse --short HEAD) as live on OpenShift ($LIVE_TAG)."
}
if [[ "$MARK_ONLY" == true ]]; then mark_live; exit 0; fi

# Latest markers from GitHub (quiet; works offline with the local tags).
git fetch --quiet --force origin "refs/tags/$LIVE_TAG:refs/tags/$LIVE_TAG" 2>/dev/null || true
git fetch --quiet --force origin "refs/tags/$IPA_TAG:refs/tags/$IPA_TAG" 2>/dev/null || true

# surface_of PATH → web | mobile | none | other
surface_of() {
  case "$1" in
    apps/mobile/*) echo mobile ;;
    apps/web/*|apps/api/*|openshift/*|charts/*) echo web ;;
    docs/*|*.md|bin/*|VERSION|altstore.json|apps/zillow-helper/*|.github/*|compose.yaml|.env.example|.editorconfig|.gitignore|.DS_Store|*/.DS_Store|build/*|release-all.sh) echo none ;;
    *) echo other ;;
  esac
}

# changed_since TAG → paths changed in commits since TAG plus uncommitted/untracked paths (one per line, unique).
changed_since() {
  { git diff --name-only "$1" HEAD 2>/dev/null
    git status --porcelain --untracked-files=all | sed -E 's/^.{3}//; s/^.* -> //'
  } | sed '/^$/d' | sort -u
}

# summarize LABEL TAG SURFACE → sets NEED (true/false/unknown) and prints the relevant files.
summarize() {
  local label="$1" tag="$2" want="$3" files count
  if ! git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    NEED=unknown
    echo "$label: no '$tag' marker yet; releasing (the marker is set after this run)."
    return
  fi
  files="$(changed_since "$tag" | while read -r f; do [[ "$(surface_of "$f")" == "$want" ]] && echo "$f"; done || true)"
  count="$(printf '%s' "$files" | grep -c . || true)"
  if [[ "$count" -gt 0 ]]; then
    NEED=true
    echo "$label: $count changed file(s) since $tag ($(git rev-parse --short "$tag"))"
    printf '%s\n' "$files" | head -15 | sed 's/^/    /'
    if [[ "$count" -gt 15 ]]; then echo "    … and $((count - 15)) more"; fi
  else
    NEED=false
    echo "$label: no changes since $tag ($(git rev-parse --short "$tag"))"
  fi
}

say 'What changed'
summarize 'OpenShift (web/API)' "$LIVE_TAG" web; WEB="$NEED"
summarize 'Mobile app (IPA)   ' "$IPA_TAG" mobile; MOBILE="$NEED"

# Changes that ship nowhere automatically, so they are not forgotten.
ALL_CHANGED="$( { changed_since "${LIVE_TAG}" 2>/dev/null || true; changed_since "${IPA_TAG}" 2>/dev/null || true; } | sort -u )"
if printf '%s\n' "$ALL_CHANGED" | grep -q '^apps/zillow-helper/'; then
  echo 'Zillow helper extension changed: reload it in the browser yourself (not part of this release).'
fi
OTHER="$(printf '%s\n' "$ALL_CHANGED" | while read -r f; do [[ -n "$f" && "$(surface_of "$f")" == other ]] && echo "$f"; done || true)"
if [[ -n "$OTHER" ]]; then echo 'Changed files outside every surface (not deployed by this script):'; printf '%s\n' "$OTHER" | head -10 | sed 's/^/    /'; fi

# Decide. --no-* wins, then --web/--mobile, then what changed (no marker = release).
decide() {
  local need="$1" force="$2" skip="$3" label="$4"
  if [[ "$skip" == true ]]; then echo false; return; fi
  if [[ "$force" == true ]]; then echo true; return; fi
  # No marker yet (first run): release it; the marker is set afterwards, so later runs compare against it.
  if [[ "$need" == unknown ]]; then echo true; return; fi
  echo "$need"
}
DO_WEB="$(decide "$WEB" "$FORCE_WEB" "$NO_WEB" 'OpenShift')"
DO_MOBILE="$(decide "$MOBILE" "$FORCE_MOBILE" "$NO_MOBILE" 'Mobile app')"

yn() { case "$1" in true) echo YES ;; false) echo NO ;; *) echo UNKNOWN ;; esac; }
if [[ "$DRY" == true ]]; then box "$Y" "DRY RUN — nothing changed" "OpenShift: $(yn "$DO_WEB")" "Mobile:    $(yn "$DO_MOBILE")"; exit 0; fi

# Up-front questions (Enter accepts the detected answer); nothing runs until they are answered.
say 'Release'
choose() { # LABEL DETECTED → true/false
  local reply hint; [[ "$2" == true ]] && hint='Y/n' || hint='y/N'
  printf '  %s? [%s] ' "$1" "$hint" >&2; read -r reply
  if [[ -z "$reply" ]]; then echo "$2"; elif [[ "$reply" =~ ^[Yy] ]]; then echo true; else echo false; fi
}
DO_WEB="$(choose 'Deploy OpenShift (web/API)' "$DO_WEB")"
DO_MOBILE="$(choose "Publish mobile IPA$( [[ "$LOCAL_FIRST" == true ]] && echo ' (local test build first)')" "$DO_MOBILE")"
if [[ "$DO_WEB" != true && "$DO_MOBILE" != true ]]; then box "$G" "✓ NOTHING TO RELEASE" "OpenShift and the mobile app are up to date."; exit 0; fi

# Version bump once, here (its own Enter = patch prompt), so both scripts see a clean tree and share one version.
if [[ -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  say 'Version bump (bin/bump.sh)'
  ./bin/bump.sh --if-dirty || failed 'Version bump (bin/bump.sh)' 'Result:   nothing deployed or published'
fi
DEPLOY_SHA="$(git rev-parse HEAD)"
LOGS="$ROOT/build/release"; mkdir -p "$LOGS"
WEB_LOG="$LOGS/oc-deploy.log" IPA_LOG="$LOGS/build-ipa.log"

mark_live_at() { git tag -f "$LIVE_TAG" "$1" >/dev/null; git push -f origin "refs/tags/$LIVE_TAG" >/dev/null 2>&1 || echo "WARNING: could not push tag $LIVE_TAG (set locally)."; }

if [[ "$LOCAL_FIRST" == true ]]; then
  # Careful, sequential flow.
  if [[ "$DO_WEB" == true ]]; then
    say 'OpenShift deployment (./bin/oc-deploy.sh)'
    ./bin/oc-deploy.sh || failed 'OpenShift deployment (./bin/oc-deploy.sh)' 'Result:   not deployed; the mobile app was not built'
    mark_live_at "$DEPLOY_SHA"
  fi
  if [[ "$DO_MOBILE" == true ]]; then
    say 'Local test IPA (./bin/build-ipa.sh --local)'
    ./bin/build-ipa.sh --local || failed 'Local test IPA (./bin/build-ipa.sh --local)' 'Result:   nothing published (ios-latest and AltStore unchanged)' "Log:      $ROOT/build/ios/ipa/flutter-build.log"
    echo; echo 'Install build/ios/ipa/aados.ipa on the phone and test it.'
    ask 'Installed IPA works, publish it?' || { box "$Y" "STOPPED BEFORE PUBLISHING" "Run ./release-all.sh --mobile when ready."; exit 0; }
    say 'Publish IPA (./bin/build-ipa.sh)'
    ./bin/build-ipa.sh || failed 'Publish IPA (./bin/build-ipa.sh)' "Log:      $ROOT/build/ios/ipa/flutter-build.log"
  fi
else
  # Fast flow: both at once, output to logs, one status line.
  WEB_PID='' IPA_PID='' WEB_RC=0 IPA_RC=0
  say "Running$( [[ "$DO_WEB" == true ]] && echo ' OpenShift')$( [[ "$DO_WEB" == true && "$DO_MOBILE" == true ]] && echo ' +')$( [[ "$DO_MOBILE" == true ]] && echo ' IPA') (logs in build/release/)"
  if [[ "$DO_WEB" == true ]]; then ./bin/oc-deploy.sh </dev/null >"$WEB_LOG" 2>&1 & WEB_PID=$!; fi
  if [[ "$DO_MOBILE" == true ]]; then ./bin/build-ipa.sh </dev/null >"$IPA_LOG" 2>&1 & IPA_PID=$!; fi
  WEB_DONE=false IPA_DONE=false
  [[ -z "$WEB_PID" ]] && WEB_DONE=true; [[ -z "$IPA_PID" ]] && IPA_DONE=true
  while [[ "$WEB_DONE" != true || "$IPA_DONE" != true ]]; do
    if [[ "$WEB_DONE" != true ]] && ! kill -0 "$WEB_PID" 2>/dev/null; then wait "$WEB_PID" && WEB_RC=0 || WEB_RC=$?; WEB_DONE=true; fi
    if [[ "$IPA_DONE" != true ]] && ! kill -0 "$IPA_PID" 2>/dev/null; then wait "$IPA_PID" && IPA_RC=0 || IPA_RC=$?; IPA_DONE=true; fi
    w=$( [[ -z "$WEB_PID" ]] && echo '–' || { [[ "$WEB_DONE" == true ]] && { [[ $WEB_RC -eq 0 ]] && echo "${G}✓ done${N}" || echo "${R}✗ failed${N}"; } || echo "${Y}running${N} ($(tail -n 1 "$WEB_LOG" 2>/dev/null | tr -d '\r' | cut -c1-40))"; } )
    i=$( [[ -z "$IPA_PID" ]] && echo '–' || { [[ "$IPA_DONE" == true ]] && { [[ $IPA_RC -eq 0 ]] && echo "${G}✓ done${N}" || echo "${R}✗ failed${N}"; } || echo "${Y}running${N} ($(tail -n 1 "$IPA_LOG" 2>/dev/null | tr -d '\r' | cut -c1-40))"; } )
    printf '\r\033[K  %s  OpenShift: %s   IPA: %s' "$(elapsed)" "$w" "$i"
    [[ "$WEB_DONE" == true && "$IPA_DONE" == true ]] || sleep 2
  done
  echo
  [[ -n "$WEB_PID" && $WEB_RC -eq 0 ]] && mark_live_at "$DEPLOY_SHA"
  if [[ -n "$WEB_PID" && $WEB_RC -ne 0 || -n "$IPA_PID" && $IPA_RC -ne 0 ]]; then
    lines=()
    if [[ -n "$WEB_PID" ]]; then [[ $WEB_RC -eq 0 ]] && lines+=("OpenShift:  ✓ deployed (tag $LIVE_TAG moved)") || lines+=("OpenShift:  ✗ failed (exit $WEB_RC) — not deployed" "            log: $WEB_LOG"); fi
    if [[ -n "$IPA_PID" ]]; then [[ $IPA_RC -eq 0 ]] && lines+=("Mobile:     ✓ IPA published") || lines+=("Mobile:     ✗ failed (exit $IPA_RC) — not published" "            log: $IPA_LOG" "            Xcode: $ROOT/build/ios/ipa/flutter-build.log"); fi
    for log in "$WEB_LOG" "$IPA_LOG"; do [[ -s "$log" ]] && grep -m1 -E 'ERROR|error:|Failed' "$log" >/dev/null 2>&1 && lines+=("First error ($(basename "$log")): $(grep -m1 -E 'ERROR|error:|Failed' "$log" | cut -c1-90)"); done
    failed 'Parallel release' "${lines[@]}"
  fi
fi

SUMMARY=("Version:    v$(tr -d '[:space:]' < VERSION)" "Commit:     $(git rev-parse --short "$DEPLOY_SHA")  ($(git log -1 --format=%s "$DEPLOY_SHA" | cut -c1-48))")
if [[ "$DO_WEB" == true ]]; then SUMMARY+=("OpenShift:  ✓ live at https://os.aadnanda.com"); else SUMMARY+=("OpenShift:  – skipped"); fi
if [[ "$DO_MOBILE" == true ]]; then SUMMARY+=("Mobile:     ✓ IPA published — refresh AadOS in AltStore"); else SUMMARY+=("Mobile:     – skipped"); fi
[[ "$LOCAL_FIRST" != true ]] && SUMMARY+=("Logs:       build/release/")
SUMMARY+=("Time:       $(elapsed)")
box "$G" "✓ RELEASE COMPLETE" "${SUMMARY[@]}"
exit 0
