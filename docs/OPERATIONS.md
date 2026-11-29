# Operations

What was created, deployed or written outside the repository, and how to undo it. Nothing here was deployed to Cloudflare, no
secret was created or set, and no payment was sent to any gateway.

## Done by the builder

| What                                                                         | Where                                             | When       | How to undo                                                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------ |
| GitHub Pages enabled with the Actions build type                             | Repository settings, `Victor-Wambua/matatu-remit` | 2026-11-29 | `gh api -X DELETE repos/Victor-Wambua/matatu-remit/pages`                                              |
| Repository description, homepage (the live demo) and ten topics              | Repository settings                               | 2026-11-29 | `gh repo edit Victor-Wambua/matatu-remit --homepage "" --description ""` and `--remove-topic` for each |
| Release `v0.1.0` and its tag                                                 | Releases                                          | 2026-11-29 | `gh release delete v0.1.0 --cleanup-tag`                                                               |
| Dependabot configuration (weekly, grouped, at most three open pull requests) | `.github/dependabot.yml`                          | 2026-11-29 | delete the file                                                                                        |

## Not done, and needed from the lead

| Need                                             | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Steps                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| **Upload the social preview image**              | GitHub has no API for it                                                                                                                                                                                                                                                                                                                                                                                                                               | Repository, Settings, General, Social preview, upload `docs/social-preview.png` (1280x640 PNG, 116 KB) |
| Add the demo link to the portfolio Projects page | Owned by the lead                                                                                                                                                                                                                                                                                                                                                                                                                                      | After the independent browser pass in `docs/ACCEPTANCE.md` is recorded                                 |
| Merge or close Dependabot pull request 1         | Merging it was denied by the permission system, so it is left for the lead. It bumps five GitHub Actions to newer majors and its CI run was green ([run 46254965459](https://github.com/Victor-Wambua/matatu-remit/actions/runs/46254965459)). Pull request 2 (TypeScript 7 and Node 26 types) was closed with a reason: TypeScript 7 is a major change the lint tooling has not been moved to, and the Node 26 types are newer than the Node 22 floor | `gh pr merge 1 --squash`, then check the next Pages deploy                                             |

## If this were deployed with a real server

The demo is static and needs none of this. These are the notes for the day it is not.

- **A second device needs a server.** Pattern B in the standards: one Worker (Hono) serving `/api/*` and the built app, D1 for the
  database. The code is shaped for it: `server/db/core.ts` is the only storage interface, `server/gateway/client.ts` the only
  gateway interface, and sessions are cookie plus CSRF. A migration file and a seed script would be added, as `server/db/schema.ts` and
  `server/seed/seed.ts` already hold the schema and the data. Not built and not tested on D1.
- **Gateway key.** The static page uses the gateway's publishable demo key, which can only create capped sandbox payments. A server
  would hold a secret key as a Worker secret (`GATEWAY_SECRET_KEY`, name only) and must be provisioned by the lead through the
  documented procedure in the gateway repository. This project never touches the gateway's own database or deployment.
- **PIN hashing cost.** 600,000 PBKDF2 iterations took about 50 ms on the builder's laptop ([measurements/PIN-HASH.md](measurements/PIN-HASH.md)).
  The free Workers plan allows 10 ms of CPU per request, so a Worker would need a paid plan or a lower cost, measured again.
- **The cut-off.** Reminders are drafted while the page is open. A real deployment needs a Cron Trigger at the cut-off to list the
  missing remittances, and a nightly reset if the database is shared. A shared demo would need a nightly reset to seed data, an
  owner-only reset, a banner saying "shared demo, resets nightly", and no real data (standards, section 14, item 4). The current demo is per
  visitor and ships a Reset demo control instead.
- **Headers.** GitHub Pages cannot send response headers, so the page carries its content policy in a `<meta>` tag
  ([measurements/demo-csp.txt](measurements/demo-csp.txt)). A server sends the headers listed in [measurements/headers.txt](measurements/headers.txt),
  including `frame-ancestors`, which a `<meta>` policy cannot set.
- **Backups and retention.** The journal is append-only and never deleted. Removing a crew member means clearing their name, masked
  phone and hash while keeping the numeric id, so the books still balance ([THREATS.md](THREATS.md), privacy).
- **A live till or paybill** through Daraja Go Live, and the crew's consent under the Data Protection Act 2019, are prerequisites for any
  real use. This project claims neither.

## Local ports

This project uses 5317 (dev) and 4317 (preview) so it does not collide with the sibling projects built on the same machine.
