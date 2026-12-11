# Database tests

These tests run the real migrations against a throw-away PostgreSQL (with small stand-ins for
Supabase's `auth` and `storage` schemas) and check permissions, seat reservation (including
parallel buyers), payment confirmation, ticket issuance and QR scanning.

```bash
# with any local PostgreSQL 15+ listening on localhost:54329 (user postgres, trust auth)
npm i -D pg
node supabase/tests/apply-migrations.mjs
node supabase/tests/db.test.mjs
```
