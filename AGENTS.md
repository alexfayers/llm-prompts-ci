# Agent instructions

Rules for changing this repo. The README is for users. Rules shared by every repo are in [.github/AGENTS.shared.md](.github/AGENTS.shared.md).

## Tests

```sh
node --test .github/actions/*/*.test.js .github/scripts/*.test.js .github/scripts/*/*.test.js
```

## Shared files

- `.github/shared-files.json` lists every file that `sync-shared-files.yml` copies to fayers-ai/prompts, fayers-ai/hooks and fayers-ai/memory, with its place in the caller and its text replacements. `.github/scripts/shared-files.js` writes them.
  - The `pr-template` action checks that each caller copy matches. `review-instructions-parity.yml` and `paths-parity.yml` also check the review rules and the tool path files.
  - `templates/paths/*.py` go to each repo's own folder (`paths-dir` in `.github/repos.json`). The files import nothing from a repo package. `names.py` gives each tool's `repo`, `package` and `command` from the synced `repos.json`, and `OWN` for the caller.
  - `pr-body.js` is the one PR body checker. `pr-body.json` holds the optional sections, the yappy tiers and the lockfiles.
  - Run as `node pr-body.js`, it reads `{"template", "body"}` JSON on stdin and prints the unfilled required sections and whether a `<!--` is left.
  - In `.github/review.json`, `approvalComment` is the owner approval comment text that `codeowner-review` accepts on the owner's own PRs, and `owner` is the repo owner's login. Without it, the account that owns the repo is the repo owner.
- `sync-shared-files.yml` writes each repo's `.github/workflows/copilot-setup-steps.yml` from `templates/copilot-setup-steps.yml` with `.github/scripts/copilot-setup-steps.js`. It adds a checkout of every other repo in `.github/repos.json` to `.deps/`, and adds `.deps/` to the repo's `.gitignore`. The sibling checkouts use the template's `actions/checkout` version, which Renovate updates. The checkouts use the default `GITHUB_TOKEN`, so every repo in `.github/repos.json` must be public.
- `sync-shared-files.yml` replaces each caller's `project-automation.yml` with this repo's copy through `.github/scripts/keep-with-inputs.js`.
  - The script keeps every `with:` input of every job. It keeps an `on:` event or the `concurrency` block of the caller only when a line that is exactly `# keep` sits directly above it.
  - It takes the template's copy of every other block. It exits non-zero when the caller has an unmarked `on:` event that the template lacks, or an unmarked `concurrency` block when the template has none.
  - Before the template removes a trigger or the `concurrency` block that callers still have, edit each caller by hand to remove it first. Otherwise the sync fails.

## Shared values

- `.github/repos.json` holds the `owner` and `ci` repo name, the GitHub App names in `apps`, and in `repos` each caller's `id`, `repo`, `package`, `command` and `paths-dir`. The sync, release, upgrade smoke, prompt checks and paths parity workflows read it, and so do `codeowner-review`, the `pr-template` check, `shared-files.js`, `copilot-setup-steps.js` and `repo-refs.js`.
  - `id` is the stable key and never changes. `names.py` keys each tool by it, and upgrade smoke matches its `repo` input against it or the `package`. `.deps/` checkouts use `package`.
  - A login in `apps` with `[bot]` added passes `codeowner-review` without a review on the shared-files and release branches.
  - Shared workflows take the ci repo from `job.workflow_repository`, not from a literal name.
- `.github/scripts/constants.js` holds the release and shared-files branch names, the Renovate branches that need no review and the Copilot reviewer login. Workflows still name the release and shared-files branches and the Copilot login, and `ci-workflow.test.js` checks each workflow copy matches.
- `.node-version` sets the Node version of CI and the upgrade smoke job. `sync-shared-files.yml` copies it to each repo. The shared Renovate preset skips `.node-version`, and only this repo's `renovate.json` updates it.
- The upgrade smoke, paths parity and prompt checks workflows read `repos.json` and `.node-version` at their own workflow commit.
- This repo's `renovate.json` turns automerge off, so a person reviews each update of the shared CI. A regex manager in it updates the Renovate version pin in `ci.yml`.

## Repo refs

- `.github/scripts/repo-refs.js` reads and rewrites `owner/name` refs to the repos in `.github/repos.json`. It reads every regular file git tracks in the folder, except `CHANGELOG.md` and symlinks.
  - `--fix --from OLD --to NEW DIR` maps each pair of the old registry to the new one, ci by `ci` and repos by `package`. A name matches only as a whole token, longest first, and `.git` may follow it. uv.lock git URLs change as text and keep their commits.
  - `--check REGISTRY [--from OLD] DIR` reads refs after `github.com/`, `github.com:`, `githubusercontent.com/`, `github>`, `uses: `, `repository: `, `-R `, `--repo ` or `repos/`, and `owner/name#N`. It fails on a ref to a registry `ci`, `repo` or `package` name that is not a current pair, when the owner is the registry or `--from` owner, or the name is not a current `ci` or `repo` name. So `other/ci` passes. With `WORKFLOW_REPOSITORY` set, it also fails when the registry's `owner/ci` differs from it.
  - `--verify REGISTRY [--from OLD] DIR` calls `gh api` to check that each `uses:` ref to a registry repo resolves, and that each old pair redirects to its new name.
- The sync runs `--fix` from the caller's copy of `repos.json` before it writes the new copy, so a registry change rewrites each caller's refs in its sync PR.
- `repo-refs.yml` runs `--check` on the PR head with the registry at its own workflow commit. In a caller, it also runs `uv lock --check`. The `pr-template` check compares the `repos.json` copy. Both read the registry at the ci repo's main, so a `repos.json` change fails each caller's open PRs until that caller's sync PR merges and the PR rebases. This repo calls it from `repo-refs-check.yml`, and the sync copies that caller.

## Blocked PRs

- `blocked.yml` sets the `unblocked` commit status on the event's PR head: pending with the blocked labels, or success when none is left. The job does not fail. A caller runs it as job `unblocked` in its own workflow on label events, apart from its main CI workflow.
- The scripts that add or remove blocked labels set `unblocked` from the PR's labels after their change, since labels added with the job's `GITHUB_TOKEN` start no workflow.
- `check-dependencies` sets `blocked:dependencies` and the `unblocked` status. On a release PR it sets only `unblocked`, from the PR's labels. A run without a PR or issue event, such as a manual run, sets `unblocked` on every open PR.
- `blocked:changes-requested` is set when the review decision is changes requested, or a reviewer with push access requested changes in their latest review. Only the latest 50 reviews are read.
- `codeowner-review` passes by review tier label. A PR with none stays pending with "Needs a review:* label". Several tier labels count as the strictest. `tiers.js` holds what each tier needs.
  - `review:agent` passes and asks no human. `review:owner` needs the repo owner's approval: the approval comment on their own PR, or an approving review on another author's PR. It assigns the repo owner to a ready PR they opened, and asks the repo owner for a review on another author's PR, as `review:non-owner` does. `review:non-owner` also needs an approval review or comment from another collaborator with write access who is not the author or repo owner, and only it asks the review owners.
  - The approval comment is a PR comment by the repo owner whose trimmed body equals `approved`, ignoring case. The approving review is the repo owner's latest review that is not a comment, when its state is approved. The comment counts only when every push, force push or branch creation since it left the PR diff unchanged, or only dropped lines the base branch already added or removed between the old and new merge-base. A review counts only when the PR diff at the head passes the same check against the PR diff at the reviewed commit.
  - The diff compares each file path, status and the added and removed lines of its patch in order. Hunk markers count, but context lines and hunk line numbers do not. A dropped line must match one base change, so repeats need as many.
  - A push may drop a changed line only when the base branch changed that same line between the old and new merge-base, so a push without a rebase may not drop lines. It may not add, reorder or repeat lines. A push that leaves the diff unreadable voids the approval.
  - Tiers that ask no one remove the pending review requests of the owners. `review:owner` on another author's PR keeps the repo owner's request. Other `codeowner-review` waits and min-reviews still apply.
  - The gate runs on PR comments and PR reviews. Reviews also reach it through the `PR review` relay. A tier label the repo owner did not add last counts as `review:non-owner`. An approval from another collaborator follows the same rules: a comment counts by the pushes since it, and a review counts by its reviewed commit. Automation creates the tier labels when a PR first waits for an approval. When automation adds any label, it updates an existing label whose color or description differs. Automation asks the repo owner again when their latest review is not a change request and their approval does not hold, such as a comment-only, dismissed or voided review.
- `pr-automation` requests a Copilot review with the automation token when a PR is marked ready, or opened as ready, without the `review:agent` label.
- With an empty automation token, `pr-automation` skips the steps that call the API with it, and the label steps remove labels with the github token. Its last step then fails the job with an error annotation.
- When a PR closes, merged or not, automation removes `blocked:checks`, `blocked:conflicts`, `blocked:changes-requested`, `pending:approval` and `auto-rebase-active`.
- Except for state labels on a closed PR, automation removes a label only when the last `labeled` event for it came from automation. GitHub records no event when someone re-adds a label that is already there.
- Review submissions and dismissals re-run labelling only in repos with a `PR review` relay caller. This repo calls it from `pr-review-relay.yml`.

## Releases

- A daily run of `releases.yml` enables auto-merge on each release PR. It uses the org app, or the RELEASER app when the org app is not set.
- `release-please.yml` writes the release note credits.
- `thanks.js` groups entries by scope under `#### scope` headings in the release PR body, the release body and the newest version of `CHANGELOG.md` on the release branch. It commits `CHANGELOG.md` only when the text changes. `release-please.yml` runs the auto-merge step after that commit. With `always-update`, each run rebuilds the release branch and commits the grouped `CHANGELOG.md` again, so each run pushes twice.
- Each repo calls `release-dispatch.yml` on push to main, which triggers `releases.yml` for that repo.
- On release PRs (`release-please--branches--main`), the shared prompt, review instructions parity, size comment and benchmark comment jobs skip. Dependency, codeowner review, labelling and auto-merge jobs still run.

## PR rebases

- Selection uses current auto-merge, review, required conversation resolution and required-check results, not the retained `auto-rebase` label.
- Pending checks keep the active PR selected. Closed PRs and definite blockers release the selection.
- Only the selected PR updates its branch. Strict required-check freshness is unchanged.
- With the `up-to-date-paths` input, the queue sets the `up-to-date` commit status on every open PR head. It is success on the selected PR when that PR changes the paths and is not behind its base. While the selected PR has success, every other PR on its base is pending. Otherwise it is success on PRs that change none of the paths and pending on the rest.
- Without the input, a base whose branch rules require `up-to-date` treats every PR as changing the paths.
- The queue sets the other PRs to pending first, then checks again that the selected PR is not behind before it sets success. If that check finds it behind, the queue sets it pending and rebases it.
- A selected PR whose merge stalls keeps every PR on its base pending, including PRs outside the paths, PRs without auto-merge and release PRs.
- A selected PR whose `up-to-date` status has been success without a break for more than 30 minutes is released. A pending status ends the run of successes. The queue sets the released PR pending with "Held too long, push to retry" and skips it until its head changes. The next PR in the paths is then selected, or the PRs outside the paths get success.
- To keep that message, the queue reads the commit statuses of each open PR in the paths on every run. It reuses the list it already read for the required checks.
- Only PRs that change the paths join the queue. Required-check selection ignores `up-to-date`.
- The queue sets `up-to-date` with the job's `GITHUB_TOKEN`, so the calling job needs `statuses: write`. Callers add `up-to-date` as a required check sourced from GitHub Actions.
- A PR event starts the queue with a `rebase-queue` repository dispatch, so a queue run that GitHub cancels never shows on the PR. Dispatch runs use the `rebase-dispatch` concurrency group. The ci-bot token needs Contents write.
- Scheduled runs refresh `codeowner-review` waits that Copilot answered on any head. These runs ask the needed owners when the PR still needs an owner approval.
- Callers need the `sync-shared-files.yml` updates merged for disabled-auto-merge events and scheduled recovery.

## Merge queue

- The `merge-group` job in `pr-automation.yml` runs on `merge_group` events with `github.token`. `merge-group.js` reads the PR number from the group's `head_ref` and reads the PR before it sets any status. It reads the base branch's required checks. For each one named `pr-template-check`, `check-dependencies` or `codeowner-review`, or ending in ` / ` and one of them, it copies the PR head's commit status, or else its latest check run, to the group commit. A missing state is failure. It sets a required `up-to-date` to success, and `unblocked` from the PR's labels, failure when blocked. A `head_ref` with no PR number sets only `unblocked`, to failure.
- A PR in the merge queue that gets a blocked label is removed from it with the automation token: on a `labeled` event, and when `syncLabel` or `check-dependencies` adds the label.
- `rebase-prs.js` skips a base branch whose rules include `merge_queue`, and changes no label or status on it.
- The `automate` and `rebase-queue` jobs skip `merge_group` events and `workflow_run` events of `gh-readonly-queue/` branches.

## PR template

- `pr-template.yml` runs on this repo's PRs with `pull_request_target`. Callers run it with `workflow_call`. It also fails on a missing PR body.

## Upgrade smoke

- Callers run `upgrade-smoke.yml` with `workflow_call`.
- HOME, the XDG folders and `LLM_PROMPTS_HOME` point at a temporary folder.
- Shims make `sudo`, `systemctl` and `launchctl` fail, so `mcp-memory setup-service` installs no system service. The shims stay on PATH for the caller's recipes.
- The shims are a shortcut. Replace them with `MCP_MEMORY_NO_SERVICE=1` once fayers-ai/memory#260 is in the latest release.
- The job runs the mcp-memory server itself on a free `MCP_MEMORY_PORT`.
- It installs the Claude Code CLI and the latest releases with `llm-prompts setup` and `llm-prompts install claude-code`. It checks that each tool is at its latest release and that Claude Code has the memory server, then runs `just upgrade-seed`.
- It points the `repo` tool's config entry at the PR head commit, then runs `llm-prompts update`. It restarts the memory server, then runs `just upgrade-smoke` and `llm-prompts update` again.
- Outside fayers-ai/hooks, it then runs `cline-hook plugins` and `.github/scripts/upgrade-smoke-hooks.sh cline-hook`. It fails if a command fails or the cline-hooks log has an error.
- `.github/scripts/upgrade-smoke-hooks.sh` runs each hook command in `~/.claude/settings.json` that matches its optional regex argument on a PreToolUse `Read` payload. It fails if a command's program is missing or the command fails. The job reads it at its own workflow commit, and `sync-shared-files.yml` copies it to each repo for the fayers-ai/hooks `upgrade-smoke` recipe.
- Each tool's start is proven by one step:
  - llm-prompts: `llm-prompts update`.
  - mcp-memory: "Restart the memory server".
  - cline-hooks: "Check the cline-hooks hooks still run", or the cline-hooks `upgrade-smoke` recipe in the cline-hooks job.
