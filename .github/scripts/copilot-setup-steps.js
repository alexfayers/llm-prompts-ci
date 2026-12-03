const DEPS_DIR = '.deps/';

function copilotSetupSteps(template, { repos }, target) {
  const checkout = template.match(/^ {6}- uses: actions\/checkout@.+$/m);
  if (!checkout) {
    throw new Error('The template has no actions/checkout step to copy.');
  }
  const siblingCheckout = ({ repo, package: pkg }) => `${checkout[0]}
        with:
          repository: \${{ github.repository_owner }}/${repo}
          path: ${DEPS_DIR}${pkg}
          persist-credentials: false
`;
  return template + repos.filter(({ repo }) => repo !== target).map(siblingCheckout).join('');
}

function ignoreDeps(gitignore) {
  if (gitignore.split('\n').includes(DEPS_DIR)) {
    return gitignore;
  }
  return `${gitignore}${gitignore && !gitignore.endsWith('\n') ? '\n' : ''}${DEPS_DIR}\n`;
}

module.exports = { copilotSetupSteps, ignoreDeps };
