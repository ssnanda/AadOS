# AadOS Claude instructions

@AGENTS.md

`AGENTS.md` is the canonical shared instruction file for this repository. Follow it in full, including its user-owned verification gate and required **What you should do next** handoff.

Every implementation handoff must also include the exact **Required rebuilds** decision block from `AGENTS.md`. Explicitly tell Sandip whether the change requires the local/browser stack, OpenShift web/API, the Flutter mobile app/IPA, both OpenShift and mobile, another artifact, or no rebuild. Give exact commands only for the required surfaces and preserve the verification gates between local testing, deployment, installed-app testing, and publication.

For a yes/no question, answer **Yes** or **No** first and add no more than one short sentence unless Sandip asks for details. Do not turn a yes/no answer into a lecture or workflow summary.
