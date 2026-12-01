# AadOS agent instructions

These instructions apply to every coding agent working in this repository. Explicit user instructions take precedence.

## Scope and source of truth

- Make requested code and configuration changes only.
- Diagnose and state the root cause before patching.
- Fix the durable source in this repository; do not use live edits as the final solution.
- Preserve unrelated user changes in the working tree.
- Do not bump versions, commit, push, deploy, publish, release, or restart services unless the user explicitly authorizes that exact next step after verification.

## User-owned verification gate

The user owns builds, tests, browser/device checks, and final verification unless they explicitly ask the agent to run a specific command.

After changing files:

1. Stop before any commit, push, deployment, IPA publication, or release.
2. Give the user exact commands to rebuild and test every affected surface.
3. State exactly what behavior to verify and where to verify it.
4. Ask the user to report whether verification passed.
5. Wait for that report. Do not treat silence or an earlier end-to-end request as verification.
6. Only after the user confirms success and authorizes the next step may an agent commit, deploy, or publish.

## Required final handoff

Every implementation response must end with a clearly labeled **What you should do next** section. Do not end with only a generic statement such as “tests were not run.” The final response must include:

- Root cause or issue found.
- Files changed.
- What changed.
- Risks, assumptions, and anything still untested.
- Exact commands the user should run next, from the correct directory.
- A short manual test checklist covering the requested behavior.
- A direct request for the user to report the result before any downstream action.

Tailor the commands to the surfaces changed. Do not prescribe irrelevant builds.

## Web verification and deployment workflow

For web/API changes, first give lightweight checks when relevant:

```sh
cd /Users/sandip/Projects/aados/apps/web
npm run check
```

For a local rebuild before browser testing, use the direct Compose command from the repository root:

```sh
cd /Users/sandip/Projects/aados
docker compose up -d --build --remove-orphans
```

Do not tell the user to run `./bin/dev-local.sh rebuild` for pre-release verification without warning: when the tree is dirty, it invokes `bin/bump.sh` and can bump, commit, tag, and push before verification. The direct Compose command above rebuilds without that release side effect.

Always provide the exact local URL or live URL and the specific browser interactions to test.

After the user confirms the local/browser verification passed, explain that the live OpenShift deployment command is:

```sh
cd /Users/sandip/Projects/aados
./bin/oc-deploy.sh
```

`oc-deploy.sh` can bump, commit, tag, and push dirty changes before deploying. Do not run it or direct the user to run it as though it were only a harmless test command. Wait for explicit deployment authorization.

## Mobile verification and IPA workflow

For Flutter changes, give the owner verification sequence:

```sh
cd /Users/sandip/Projects/aados/apps/mobile
flutter pub get
flutter analyze
flutter test
flutter run
```

Include a device/simulator checklist for the changed behavior. After the app passes interactive verification, the local, non-publishing IPA build is:

```sh
cd /Users/sandip/Projects/aados
./bin/build-ipa.sh --local
```

Ask the user to install and verify that IPA. Only after they confirm the installed IPA passed and explicitly authorize publication should the publishing command be proposed or run:

```sh
cd /Users/sandip/Projects/aados
./bin/build-ipa.sh
```

The publishing command can bump/commit/push, update `altstore.json`, move the rolling tag, and replace the GitHub release. Never collapse local app verification, IPA verification, and publication into one assumed-success step.

## Communication style

- Lead with the outcome and use plain language.
- Be concise, but never omit the concrete next action.
- Distinguish clearly between what the agent changed, what the agent checked, and what the user must verify.
- If both web and mobile changed, present separate web and mobile rebuild/test sections in order.
- When verification succeeds, state the next gated action and ask for authorization rather than assuming it.

