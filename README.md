# Universal ERP — Firebase + Cloudflare foundation

This is a **separate starter project**. It does not modify the existing `smart-school-erp` repository.

## Stack
- React + TypeScript + Vite
- Firebase Authentication and Cloud Firestore
- Cloudflare Workers for the API edge
- Cloudflare Pages can host the Vite frontend; R2 can be added for file storage

## Local setup
1. Create a new Firebase project in the Firebase Console.
2. Enable the sign-in providers you intend to use (start with Email/Password).
3. Create a Firestore database and deploy `firestore.rules`.
4. Copy `.env.example` to `.env.local` and fill in the Firebase Web App config.
5. Run `npm install`, then `npm run dev`.
6. In another terminal run `npx wrangler dev` from the project root.

## Cloudflare deployment
- Create a Cloudflare account and authenticate Wrangler: `npx wrangler login`.
- Deploy the Worker: `npm run deploy:worker`.
- Deploy the Vite `dist/` directory to Cloudflare Pages (build command `npm run build`, output directory `dist`).
- Set `VITE_API_BASE_URL` in the Pages build environment to the deployed Worker URL.
- Set `ALLOWED_ORIGIN` to the exact production Pages/custom-domain origin using Wrangler vars.

## Security and architecture notes
- Firebase web config values are public client configuration, not server credentials.
- Never expose Firebase service-account JSON or privileged secrets in `VITE_*` variables.
- The Firestore rules are a starting point, not a complete production policy. Tenant member documents must be created only by trusted server-side provisioning.
- Before production, implement Firebase ID-token verification in the Worker, role/permission checks, tenant-scoped data validation, audit logs, rate limiting, backups, and automated security tests.
- Industry modules are a roadmap, not implemented workflows yet.

## Planned platform layers
1. Identity: Firebase Auth, MFA, account recovery, role and permission registry.
2. Tenant core: companies, branches, memberships, subscriptions, fiscal years.
3. Shared ERP: CRM, HR, finance, procurement, inventory, assets, projects, documents, workflows, analytics.
4. Industry packages: education, healthcare, manufacturing, retail, trading, construction, hospitality and more.
5. Edge services: Cloudflare Workers, Pages, R2, CDN, WAF and scheduled jobs.
