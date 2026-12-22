# Setup

## Local prerequisites

- Node.js 22.18 or later and npm.
- Python 3.12 for the loan-app tests.
- Docker for the isolated QA preview image.
- GitHub Actions secrets/variables described in the root README for deployment.

Install the Node dependencies with `npm ci`. Install Python test dependencies with `python -m pip install -r loan-app/requirements.txt`. Copy `.env.example` to an ignored `.env` and configure the watcher provider, read-only GitHub API access, and SonarQube values.

## Runtime remediation prerequisites

Install the Tirion CLI and configure its model/provider. `TIRION_WORKSPACES_ROOT` must be an absolute directory containing clean checkouts at `<owner>/<repository>`, with the checkout HEAD equal to the deployment SHA. Set the path in `.env`; the watcher checks the resolved checkout and refuses a dirty or mismatched working tree. Set `TIRION_CLI` only if the executable is not named `tirion` on `PATH`.

Tirion's `--prompt-permission-mode fail-on-ask` prevents interactive permission prompts from hanging the scheduler. Omega supplies a host allowlist for github.com, api.github.com, and the configured SONAR_HOST_URL host to each remediation run. Configure each remediation checkout’s Local permissions for any additional required operations. Do not use unrestricted network consent. The watcher `GITHUB_TOKEN` is read-only and is stripped before Tirion starts; configure Tirion/`gh` write authorization separately. Keep all credentials in local environment/configuration, never in committed examples.

## Start and verify

- `npm start` starts the polling service.
- `scripts/run-qa-tests.sh` runs the normal loan-app suite (the known QA regression is strict-xfail in the suite).
- `scripts/simulate-qa-regression.sh` runs that one scenario as a hard-failure reproduction.
- `npm test && npm run lint` validates Omega workflows and JavaScript/TypeScript syntax.

See [`demo-script.md`](demo-script.md) for an end-to-end walkthrough and [`../tirion/README.md`](../tirion/README.md) for the remediation contract.
