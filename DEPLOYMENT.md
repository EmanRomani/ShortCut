# Automatic Cloudflare deployments

The workflow in `.github/workflows/cloudflare.yml` checks pull requests and deploys all three Workers when code lands on `main`. Both a direct push to `main` and merging a pull request into `main` trigger deployment. Pushing to `emans-branch` alone does not deploy; an open pull request targeting `main` runs checks only.

## One-time setup

1. In [Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens), create a token using the **Edit Cloudflare Workers** template. Restrict Account Resources to the account that owns Shortcut. Keep the template's Workers permissions and add **Account > D1 > Edit** for migrations. The account must also allow access to the existing R2 and Vectorize bindings; include **Workers R2 Storage > Edit** and **Vectorize > Read** if not already present. This workflow deploys an AI/browser binding but does not invoke AI models or browser sessions during CI.
2. Open the repository's [Actions secrets settings](https://github.com/EmanRomani/Tech-League---Championship-Round-Cloudflare-/settings/secrets/actions).
3. Create this **repository secret** (not a plain variable):

| Name | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | The token created in step 1 |

Paste the token directly into GitHub's secret field. Do not put it in a source file, commit, issue, or chat. The existing local `wrangler login` session does not authenticate a GitHub Actions runner.
The workflow defaults to the account ID `6786a66cdc6e769bdda2013c5c4d65fe`; set the `CLOUDFLARE_ACCOUNT_ID` repository secret only if deploying to a different account.

4. Commit the workflow and this documentation on your branch, push, and merge the pull request into `main`. The first successful production run confirms the credentials and deployment permissions are correct. These local file changes alone do not enable automatic deployment.

## What runs

1. Install dependencies from `package-lock.json` with Node 22.14.0.
2. Run TypeScript checking and the backend tests.
3. Build the Events, Tracker, and app Workers without publishing them.
4. On `main` only, apply pending migrations to production D1.
5. Deploy `events-demo`, `tracker-demo`, and `shortcut-app`, in that order.
6. Check that the deployed app's health and D1-backed tools endpoints return successful HTTP responses.

Failed checks prevent deployment. A migration or deploy failure stops subsequent steps; a production failure does not automatically roll back earlier successful migrations or Worker deployments. The three deployments are separate releases.

The workflow uses the Wrangler version installed by the lockfile. It does not recreate databases, buckets, or indexes. Its GitHub token has read-only repository access. Deployment secrets are only used in the production job, which never runs for pull requests. Production runs are not canceled midway when another commit arrives.

## View results or retry

Open the repository's [Actions tab](https://github.com/EmanRomani/Tech-League---Championship-Round-Cloudflare-/actions), select **Check and deploy Cloudflare Workers**, then open the latest run. Green means all requested steps passed. A failed step includes its logs. A failed post-deployment endpoint check means deployment may already have succeeded; check the error before retrying.

Once the workflow exists on `main`, **Run workflow** can manually trigger it with `main` selected. Other branches run checks without deploying. Avoid configuring a second automatic production deployment path through Workers Builds for these same Workers while this workflow is in use.

Automatic deployment does not block a failing pull request from being merged by itself. Requiring the **Typecheck, test, and build** status check in branch protection is a separate repository setting.

## References

- [Cloudflare GitHub Actions authentication](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)
- [Cloudflare API token permissions](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
