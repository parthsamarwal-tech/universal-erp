# Universal ERP — Firebase + Cloudflare

A separate multi-tenant ERP foundation. It does not modify the existing Smart School ERP repository.

## Stack
- React 19 + TypeScript + Vite frontend
- Firebase Authentication for identity
- Cloudflare Workers API with Firebase ID-token verification
- Cloudflare D1 for platform users, tenants, branches and invitations
- Firestore rules retained as a separate starter policy; the current admin APIs use D1

## Local frontend
1. Create a Firebase project and enable Email/Password sign-in.
2. Register a Firebase Web App and copy its public configuration.
3. Copy `.env.example` to `.env.local` and fill the `VITE_FIREBASE_*` values.
4. Set `VITE_API_BASE_URL=http://localhost:8787`.
5. Run `npm install`, then `npm run dev`.

## Cloudflare D1 and Worker setup
1. Install Wrangler and authenticate: `npx wrangler login`.
2. Create a D1 database: `npx wrangler d1 create universal-erp-core`.
3. Copy the returned database ID into `wrangler.toml`, replacing the placeholder.
4. Set `FIREBASE_PROJECT_ID` in `wrangler.toml` to the exact Firebase Project ID.
5. Apply migrations locally: `npx wrangler d1 migrations apply universal-erp-core --local`.
6. Apply migrations remotely: `npx wrangler d1 migrations apply universal-erp-core --remote`.
7. Set a long random bootstrap secret: `npx wrangler secret put SUPER_ADMIN_BOOTSTRAP_KEY`.
8. Set `ALLOWED_ORIGIN` to the exact frontend origin (no wildcard).
9. Deploy the Worker: `npm run deploy:worker`.
10. Set the deployed Worker URL as `VITE_API_BASE_URL` in the frontend build environment.

## First Super Admin
1. Create the intended platform owner account in Firebase Authentication.
2. Sign in to the frontend once, so the Firebase user token is available.
3. Send a one-time authenticated `POST /api/admin/bootstrap` request with the header `X-Bootstrap-Key: <configured-secret>`. The endpoint accepts the first request only. Do not share the bootstrap secret in chat, source control or browser code.
4. Remove/rotate the bootstrap secret after initialization.

The frontend currently contains a sign-in screen, company/branch management and tenant user management. The bootstrap request is an operator setup step; it is not exposed as a public UI button.

## User invitations and roles
- Existing Firebase users can be assigned directly to a company.
- New email addresses create a pending invitation record. Email delivery is **not configured yet**; an email provider and secure delivery workflow are still required.
- A pending invitation is accepted when the matching email signs in to the API.
- Tenant roles: owner, admin, manager, staff and viewer. The owner cannot be disabled or demoted through the current endpoint; transfer-of-ownership workflow remains to be built.

## Build and deployment status
- GitHub Actions runs the frontend TypeScript/Vite build on pushes and pull requests.
- Configure Firebase and Cloudflare account resources before deployment. No production deployment or live database is included by merely pushing this repository.

## Security limitations before production
- Add verified email/MFA policy, rate limiting and abuse protection.
- Implement invitation expiry, revocation and secure email delivery.
- Add explicit owner transfer and granular module permissions.
- Ensure tenant suspension blocks all tenant API access, not just UI visibility.
- Add audit events, backups, restore drills and cross-tenant isolation tests.
- Review Firestore rules against the final data model. The current D1-backed admin API does not make Firestore rules production-ready.

## Roadmap
Shared ERP packages: CRM, HR, finance, procurement, inventory, assets, projects, documents, approvals, automation and analytics. Industry packages are planned and are not yet implemented workflows.
