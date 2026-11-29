# llm-prompts-ci

Shared GitHub Actions for the llm-prompts, cline-hooks and mcp-memory repositories.

## Secrets

- Callers: `CI_BOT_CLIENT_ID`, `CI_BOT_PRIVATE_KEY`, `PROJECTS_TOKEN`.
- This repo: `RELEASER_CLIENT_ID`, `RELEASER_PRIVATE_KEY`.

## Blocked PRs

- A PR is blocked while it has the `blocked` label or a `blocked:<reason>` label.
- `blocked.yml` fails when the event's PR has a blocked label. A caller runs it as job `unblocked` and gates a job with `needs: unblocked` only.
- A blocked PR shows the `unblocked` job as failed and the gated jobs as skipped. The failure is the label, not a broken check.
- Automation adds one label per reason:
  - `blocked:dependencies`: a "Depends on" or "Blocked by" link is open.
  - `blocked:conflicts`: the PR has merge conflicts.
  - `blocked:checks`: a required check failed.
  - `blocked:changes-requested`: the review decision is changes requested, or a reviewer with push access requested changes in their latest review. Only the latest 50 reviews are read.
- `pending:approval` marks a PR waiting for a required approval. It does not block CI.
- `owner-reviewed` passes the owner review in `codeowner-review` for every required owner. Other `codeowner-review` waits and min-reviews still apply.
  - The label counts only when the repo owner added it last, and every push, force push or branch creation since then left the PR diff unchanged. The diff compares each file path, status and the added and removed lines of its patch. Context lines and hunk line numbers do not count.
  - A push that changes the diff, or leaves it unreadable, removes the label. A rebase that keeps the diff keeps the label.
  - Once the label counts, `codeowner-review` removes the pending review requests of the owners it asks. Other requested reviewers stay.
  - Automation creates the label when a PR first waits for an approval.
- When a PR closes, merged or not, automation removes `blocked:checks`, `blocked:conflicts`, `blocked:changes-requested`, `pending:approval` and `auto-rebase-active`.
- Except for `owner-reviewed` on a push and state labels on a closed PR, automation removes a label only when the last `labeled` event for it came from automation. A label a person added stays. GitHub records no event when someone re-adds a label that is already there.
- Review submissions and dismissals re-run labelling only in repos with a `pr-review.yml` relay.

## Releases

- `releases.yml` runs release-please for llm-prompts, cline-hooks and mcp-memory with the RELEASER app. A daily run also enables auto-merge on each release PR.
- `release-please.yml` credits each release note line with its PR author, except bots and the repo owner.
- Each repo calls `release-dispatch.yml` on push to main, which triggers `releases.yml` for that repo.
- On release PRs (`release-please--branches--main`), the shared prompt, review instructions parity, size comment and benchmark comment jobs skip. Dependency, codeowner review, labelling and auto-merge jobs still run.

## PR rebases

- Each base branch has one active PR, marked `auto-rebase-active`.
- Selection uses current auto-merge, review, required conversation resolution and required-check results, not the retained `auto-rebase` label.
- Pending checks keep the active PR selected. Closed PRs and definite blockers release the selection.
- Only the selected PR updates its branch. Strict required-check freshness is unchanged.
- With the `up-to-date-paths` input, the queue sets the `up-to-date` commit status on every open PR head. It is success when the PR changes none of the paths, or when it is the selected PR and not behind its base. Otherwise it is pending. Only PRs that change the paths join the queue, and required-check selection ignores `up-to-date`. Callers add `up-to-date` as a required check, sourced from the app that owns the automation token. That app, or the `PROJECTS_TOKEN` fallback, needs Commit statuses write.
- The `up-to-date` status does not record which base commit it was checked against. A PR can merge in the short window after the base moves and before the next queue run sets it back to pending.
- A PR event starts the queue with a `rebase-queue` repository dispatch, so a queue run that GitHub cancels never shows on the PR. The dispatch needs the ci-bot token to have Contents write, including the `PROJECTS_TOKEN` fallback.
- Scheduled runs refresh `codeowner-review` waits that Copilot answered on any head. These runs ask the needed owners when the PR still needs an owner approval.
- `sync-shared-files.yml` opens caller updates in llm-prompts, cline-hooks and mcp-memory. Merge those updates to enable disabled-auto-merge events and scheduled recovery.

## PR template

- `pr-template.yml` runs on this repo's PRs with `pull_request_target`. Callers run it with `workflow_call`.
- The check fails when the PR body is missing or has an empty `## What` or `## Why` section, or keeps a `<!--` placeholder comment.
- Bot PRs are exempt.

## Upgrade smoke

- `upgrade-smoke.yml` checks that the latest releases upgrade to the PR head. Callers run it with `workflow_call` and input `repo`: `llm-prompts`, `cline-hooks` or `mcp-memory`.
- It runs on Ubuntu and macOS. HOME, the XDG folders and `LLM_PROMPTS_HOME` point at a temporary folder.
- Shims make `sudo`, `systemctl` and `launchctl` fail, so `mcp-memory setup-service` installs no system service. The shims stay on PATH for the caller's recipes, so a recipe that needs `sudo` fails.
- The shims are a shortcut. Replace them with `MCP_MEMORY_NO_SERVICE=1` once mcp-memory#260 is in the latest release.
- The job runs the mcp-memory server itself on a free `MCP_MEMORY_PORT`.
- It installs the Claude Code CLI and the latest releases with `llm-prompts setup` and `llm-prompts install claude-code`. It checks that each tool is at its latest release and that Claude Code has the memory server, then runs `just upgrade-seed`.
- It points the `repo` tool's config entry at the PR head commit, then runs `llm-prompts update`. It restarts the memory server, then runs `just upgrade-smoke` and `llm-prompts update` again.
- Outside cline-hooks, it then runs `cline-hook plugins` and each `cline-hook` command in `~/.claude/settings.json` on a PreToolUse `Read` payload. It fails if a command fails or cline-hooks logs an error.
- Each tool's start is proven by one step:
  - llm-prompts: `llm-prompts update`.
  - mcp-memory: "Restart the memory server".
  - cline-hooks: "Check the cline-hooks hooks still run", or the cline-hooks `upgrade-smoke` recipe in the cline-hooks job.
- The calling repo's justfile must have `upgrade-seed` and `upgrade-smoke` recipes.
- Callers gate the job with `needs: unblocked`, like their other test jobs.

## Tests

```sh
node --test .github/actions/*/*.test.js .github/scripts/*.test.js .github/scripts/*/*.test.js
```
