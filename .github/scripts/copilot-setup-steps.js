const fs = require('node:fs');
const path = require('node:path');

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

if (require.main === module) {
  const [templatePath, reposPath, target, targetDir] = process.argv.slice(2);
  const workflow = copilotSetupSteps(fs.readFileSync(templatePath, 'utf8'), JSON.parse(fs.readFileSync(reposPath, 'utf8')), target);
  fs.writeFileSync(path.join(targetDir, '.github', 'workflows', 'copilot-setup-steps.yml'), workflow);
  const gitignorePath = path.join(targetDir, '.gitignore');
  fs.writeFileSync(gitignorePath, ignoreDeps(fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : ''));
}

module.exports = { copilotSetupSteps, ignoreDeps };
