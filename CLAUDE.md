# AadOS Claude instructions

@AGENTS.md

`AGENTS.md` is the canonical shared instruction file for this repository. Follow it in full, including its user-owned verification gate and required **What you should do next** handoff.

Every implementation handoff starts with a bold first line naming the surface and its script: **WEB ONLY → `./bin/oc-deploy.sh`**, **MOBILE ONLY → `./bin/build-ipa.sh`**, **BOTH → `./release-all.sh`**, or **NEITHER**. If the next `./release-all.sh` will cover more because earlier changes are unreleased, say that on the same line. The handoff also includes the exact **Required rebuilds** decision block from `AGENTS.md`. Give local test commands only for the surfaces that changed: Docker compose for web, `flutter run` for mobile. The release step is the script named on the first line, run from `/Users/sandip/Projects/aados`. `./release-all.sh` always works as well (see **Release command** in `AGENTS.md`).

For a yes/no question, answer **Yes** or **No** first and add no more than one short sentence unless Sandip asks for details. Do not turn a yes/no answer into a lecture or workflow summary.
