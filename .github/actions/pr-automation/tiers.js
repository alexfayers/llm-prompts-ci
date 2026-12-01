const { approvalComment, owner } = require('../../review.json');

if (typeof approvalComment !== 'string' || !approvalComment.trim()) throw new Error('.github/review.json needs a non-empty approvalComment string');
/** The owner approval comment text, trimmed and lower-cased for comparison. */
const APPROVAL_COMMENT = approvalComment.trim().toLowerCase();
if (owner !== undefined && (typeof owner !== 'string' || !owner.trim())) throw new Error('.github/review.json owner must be a non-empty login when set');
/** The repo owner's login, from `owner` in review.json, or the repo's owning account when unset. */
const ownerLogin = (repo) => (owner?.trim() ?? repo.owner).toLowerCase();

const tierLabel = (suffix, description) => ({ name: `review:${suffix}`, color: '0e8a16', description });

/** What each review tier needs. The owner approval is a comment on the owner's own PR and an approving review on another author's PR, the other approval a review or comment from another collaborator. `assignOwner` assigns the repo owner to their own PR. */
const TIERS = {
  'review:agent': { label: tierLabel('agent', 'Agent review only, no human approval'), owner: false, other: false, requestOwners: false, assignOwner: false },
  'review:owner': { label: tierLabel('owner', 'Needs the repo owner approval'), owner: true, other: false, requestOwners: false, assignOwner: true },
  'review:non-owner': { label: tierLabel('non-owner', 'Needs the owner approval and another collaborator approval'), owner: true, other: true, requestOwners: true, assignOwner: false },
};
const NEEDS_TIER_LABEL = 'Needs a review:* label';

/** The strictest tier among the labels, or undefined. */
const tierOf = (names) => Object.values(TIERS).findLast(({ label }) => names.includes(label.name));

/** The tier verdict for a PR's labels. `approvals.owner` and `approvals.other` are looked up only when the tier needs them. `ownerReview` asks for the owner approval as a review. */
async function tierResult(names, approvals, ownerReview = false) {
  const tier = tierOf(names);
  if (!tier) return { state: 'pending', description: NEEDS_TIER_LABEL, tier };
  if (tier.owner && !(await approvals.owner())) return { state: 'pending', description: ownerReview ? 'Needs an approving review from the owner' : `Needs the owner to comment "${approvalComment}"`, tier };
  if (tier.other && !(await approvals.other())) return { state: 'pending', description: 'Needs an approval from another collaborator', tier };
  return { state: 'success', description: `Review tier ${tier.label.name} met`, tier };
}

module.exports = { APPROVAL_COMMENT, ownerLogin, TIERS, NEEDS_TIER_LABEL, tierResult };
