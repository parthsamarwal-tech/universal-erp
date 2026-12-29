# Universal ERP — tenant foundation

## Canonical data model

- `userProfiles/{uid}`: user-owned display profile only. Authentication identity remains in Firebase Auth.
- `tenantMembers/{tenantId}__{uid}`: server-provisioned membership, with `tenantId`, `userId`, `role`, `status`, and timestamps. Clients cannot create or modify memberships.
- `tenants/{tenantId}`: one tenant/company workspace.
- `tenants/{tenantId}/companies/{companyId}`: legal/business entities under the tenant (optional when tenant itself is one company).
- `tenants/{tenantId}/branches/{branchId}`: branch records.
- `tenants/{tenantId}/settings/{settingId}`: tenant configuration.
- `tenants/{tenantId}/modules/{moduleId}`: enabled industry and shared ERP modules.
- `tenants/{tenantId}/auditLogs/{eventId}`: append-only audit events (write through trusted server code in production).

## Membership roles

Initial roles: `owner`, `admin`, `manager`, `staff`, `viewer`. The current Firestore rules intentionally permit reads to active tenant members and writes only to owners/admins. This is a conservative bootstrap policy, not the final granular module permission system.

Membership document ID must be `<tenantId>__<firebaseUid>`; its data must include:
```json
{
  "tenantId": "tenant-id",
  "userId": "firebase-auth-uid",
  "role": "owner",
  "status": "active"
}
```

## Provisioning boundary

Do not allow a browser client to create tenant membership, assign roles, or elevate access. A trusted backend must verify the Firebase ID token, validate the caller's authority, and then create the tenant and owner membership using Firebase Admin SDK. Never put service-account credentials in the Vite client or Git repository.

## Required before production

1. Implement and test Firebase ID-token verification in the Cloudflare Worker.
2. Add server-side tenant/company/branch provisioning and role changes.
3. Replace broad admin-only writes with module-specific permission checks and field validation.
4. Add audit logging, rate limiting, backup/restore, data retention and automated cross-tenant isolation tests.
5. Configure Firebase App Check and appropriate authentication protections.
