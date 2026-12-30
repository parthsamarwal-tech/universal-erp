# Cloudflare deployment settings

This repository has two separate deployable pieces. Do not use `wrangler preview` as a Cloudflare deployment command.

## Frontend (Cloudflare Pages)

- Build command: `npm run build`
- Build output directory: `dist`
- Root directory: repository root
- Configure the `VITE_FIREBASE_*` values and `VITE_API_BASE_URL` as Pages build environment variables.
- The frontend build is a Vite static-site build; it does not deploy the Worker.

## API (Cloudflare Worker)

- Deploy command: `npm run deploy:worker` (equivalent to `wrangler deploy`)
- Wrangler config: `wrangler.toml`
- Apply D1 migrations separately with Wrangler before relying on newly added schema.
- Configure secrets using `wrangler secret put`; never put secret values in source control.

## Preview vs production isolation

The checked-in `wrangler.toml` currently binds the Worker to the production D1 database. Do not add a Preview environment or run Preview deployments against that binding unless production-data access is explicitly intended.

For isolated Preview deployments, first create a separate D1 database, then add a `[env.preview]` configuration with its own D1 database binding and Preview-safe variables. Apply migrations to that Preview database separately.

## Troubleshooting

The command `npx wrangler preview` starts Wrangler's local/experimental preview flow; it is not the normal production deployment command. If a Cloudflare dashboard build log shows that command as its deploy command, change the Worker deploy command to `npm run deploy:worker`. If the project is a Pages frontend, use `npm run build` and `dist` instead.
