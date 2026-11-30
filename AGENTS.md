# Agent instructions

Rules for changing this repo. The README is for users.

## Tests

```sh
node --test .github/actions/*/*.test.js .github/scripts/*.test.js .github/scripts/*/*.test.js
```

## Shared files

- `.github/instructions/*.instructions.md` are synced to llm-prompts, cline-hooks and mcp-memory by `sync-shared-files.yml`. `review-instructions-parity.yml` checks the copies match.
- `sync-shared-files.yml` replaces each caller's `project-automation.yml` with this repo's copy through `.github/scripts/keep-with-inputs.js`.
  - The script keeps every `with:` input of every job. It keeps an `on:` event or the `concurrency` block of the caller only when a line that is exactly `# keep` sits directly above it.
  - It takes the template's copy of every other block. It exits non-zero when the caller has an unmarked `on:` event that the template lacks, or an unmarked `concurrency` block when the template has none.
  - Before the template removes a trigger or the `concurrency` block that callers still have, edit each caller by hand to remove it first. Otherwise the sync fails.

## Blocked PRs

- `blocked.yml` fails when the event's PR has a blocked label. A caller runs it as job `unblocked` in its own workflow on label events, apart from its main CI workflow.
- `blocked:changes-requested` is set when the review decision is changes requested, or a reviewer with push access requested changes in their latest review. Only the latest 50 reviews are read.
- `owner-reviewed` counts only when the repo owner added it last, and every push, force push or branch creation since then left the PR diff unchanged, or only dropped lines the base branch already added or removed between the old and new merge-base.
  - The diff compares each file path, status and the added and removed lines of its patch in order. Hunk markers count, but context lines and hunk line numbers do not. A dropped line must match one base change, so repeats need as many.
  - A push may drop a changed line only when the base branch changed that same line between the old and new merge-base, so a push without a rebase may not drop lines. It may not add, reorder or repeat lines.
  - A push that leaves the diff unreadable also removes the label.
  - Once the label counts, `codeowner-review` removes the pending review requests of the owners it asks. Other requested reviewers stay. Other `codeowner-review` waits and min-reviews still apply.
  - Automation creates the label when a PR first waits for an approval.
- When a PR closes, merged or not, automation removes `blocked:checks`, `blocked:conflicts`, `blocked:changes-requested`, `pending:approval` and `auto-rebase-active`.
- Except for `owner-reviewed` on a push and state labels on a closed PR, automation removes a label only when the last `labeled` event for it came from automation. GitHub records no event when someone re-adds a label that is already there.
- Review submissions and dismissals re-run labelling only in repos with a `pr-review.yml` relay.

## Releases

- A daily run of `releases.yml` enables auto-merge on each release PR. It uses the RELEASER app.
- `release-please.yml` writes the release note credits.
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
- A PR event starts the queue with a `rebase-queue` repository dispatch, so a queue run that GitHub cancels never shows on the PR. Dispatch runs use the `rebase-dispatch` concurrency group. The ci-bot token needs Contents write, including the `PROJECTS_TOKEN` fallback.
- Scheduled runs refresh `codeowner-review` waits that Copilot answered on any head. These runs ask the needed owners when the PR still needs an owner approval.
- Callers need the `sync-shared-files.yml` updates merged for disabled-auto-merge events and scheduled recovery.

## PR template

- `pr-template.yml` runs on this repo's PRs with `pull_request_target`. Callers run it with `workflow_call`. It also fails on a missing PR body.

## Upgrade smoke

- Callers run `upgrade-smoke.yml` with `workflow_call`.
- HOME, the XDG folders and `LLM_PROMPTS_HOME` point at a temporary folder.
- Shims make `sudo`, `systemctl` and `launchctl` fail, so `mcp-memory setup-service` installs no system service. The shims stay on PATH for the caller's recipes.
- The shims are a shortcut. Replace them with `MCP_MEMORY_NO_SERVICE=1` once mcp-memory#260 is in the latest release.
- The job runs the mcp-memory server itself on a free `MCP_MEMORY_PORT`.
- It installs the Claude Code CLI and the latest releases with `llm-prompts setup` and `llm-prompts install claude-code`. It checks that each tool is at its latest release and that Claude Code has the memory server, then runs `just upgrade-seed`.
- It points the `repo` tool's config entry at the PR head commit, then runs `llm-prompts update`. It restarts the memory server, then runs `just upgrade-smoke` and `llm-prompts update` again.
- Outside cline-hooks, it then runs `cline-hook plugins` and each `cline-hook` command in `~/.claude/settings.json` on a PreToolUse `Read` payload. It fails if a command fails or cline-hooks logs an error.
- Each tool's start is proven by one step:
  - llm-prompts: `llm-prompts update`.
  - mcp-memory: "Restart the memory server".
  - cline-hooks: "Check the cline-hooks hooks still run", or the cline-hooks `upgrade-smoke` recipe in the cline-hooks job.
