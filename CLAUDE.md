# Flow Accounts — Claude Guidelines

## Project overview

Internal social media management tool. Backend: Express + Prisma + BullMQ. Frontend: React 18 + shadcn/ui (base-nova style).

---

## Frontend rules

### No raw HTML in page components

Page components (`src/pages/**`) and composite components (`src/components/shared/`, `src/components/layout/`, `src/components/platform/`) must use shadcn/ui components for all content. Raw layout divs are acceptable only when no shadcn equivalent exists (e.g., flex containers, grid wrappers).

**Correct:**
```tsx
<Card>
  <CardContent>
    <Avatar>...</Avatar>
    <Badge variant="outline">Connected</Badge>
  </CardContent>
</Card>
```

**Wrong:**
```tsx
<div className="rounded-lg border p-4">
  <div className="flex gap-2">
    <span className="badge">Connected</span>
  </div>
</div>
```

### shadcn/ui component rules

- **Do not edit files in `src/components/ui/`** — these are managed by shadcn CLI. Run `npx shadcn add <component>` to install new ones.
- This project uses **base-nova style** which uses `@base-ui/react` internally, not `@radix-ui/react`.
- `SidebarMenuButton` uses `render` prop instead of `asChild`:
  ```tsx
  // Correct
  <SidebarMenuButton render={<NavLink to="/dashboard" />}>...</SidebarMenuButton>
  // Wrong
  <SidebarMenuButton asChild><NavLink /></SidebarMenuButton>
  ```
- `Button` `size` prop accepts `"icon-sm"` (defined in button.tsx variants) — use for icon-only buttons.

### If a shadcn component doesn't exist

Create a new file in `src/components/shared/` and use shadcn primitives inside it. Never copy-paste raw HTML patterns repeatedly across pages.

### Component locations

| What | Where |
|------|-------|
| shadcn primitives | `src/components/ui/` |
| Reusable shared components | `src/components/shared/` |
| Platform-specific (icon, label) | `src/components/platform/` |
| Layout (sidebar, shell) | `src/components/layout/` |
| Page + its sub-components | `src/pages/<PageName>/` |

### Custom hooks

All API calls live in hooks, never inline in components:

| Hook | Responsibility |
|------|---------------|
| `useAccounts` | fetch, connect, disconnect social accounts |
| `usePublish` | publish to platforms, retry |
| `useAudit` | paginated audit log |

### Styling

> **Tailwind version**: This project uses **Tailwind v3**. Do not use Tailwind v4 utilities (`outline-ring/50`, `@import "tailwindcss"`, `@import "shadcn/tailwind.css"`, etc.). CSS variable opacity modifiers like `bg-primary/50` work only for colors defined via `var()` — not oklch values. Use `color-mix()` for opacity on oklch values instead.

- Dark theme only. Base color: `zinc-950`. Accent: primary (oklch-based).
- Use `cn()` from `@/lib/utils` for conditional class merging.
- Color tokens: `bg-background`, `text-foreground`, `text-muted-foreground`, `border-border` — never hardcode `zinc-*` in components.
- Platform brand colors use utility classes: `platform-youtube`, `platform-facebook`, `platform-instagram`, `platform-tiktok` (defined in `index.css`).
- Fonts: DM Sans (body), DM Mono (numeric/code data).

### Utility functions (`src/lib/utils.ts`)

- `cn(...classes)` — class merging
- `formatNumber(n)` — 1500 → "1.5K"
- `formatDate(iso)` — localized date string (vi-VN)
- `formatRelativeTime(iso)` — "2 hours ago"

---

## Backend rules

### Never store plaintext tokens

All OAuth access/refresh tokens must be encrypted before writing to DB and decrypted after reading:

```typescript
import { encrypt, decrypt } from '../utils/encryption'

// Write
encryptedAccessToken: encrypt(rawToken)

// Read
const rawToken = decrypt(account.encryptedAccessToken)
```

### Audit every state-changing action

Call `logAudit()` for: login, connect account, disconnect account, publish, retry publish.

```typescript
import { logAudit } from '../services/auditLog'

await logAudit(userId, 'PUBLISH', postId, { platform, accountId })
```

### Route authorization

Use the auth middleware for every protected route:

```typescript
import { authenticate, requireRole } from '../middleware/auth'

router.get('/', authenticate, requireRole('ADMIN'), handler)  // admin only
router.post('/', authenticate, requireRole('ADMIN', 'EDITOR'), handler) // admin + editor
router.get('/public', authenticate, handler)  // any authenticated user
```

### OAUTH_MODE

- `"mock"` — uses `src/services/oauthProviders/mock.ts`. No real API calls. Safe for local dev.
- `"real"` — uses actual Facebook/Google OAuth. Requires valid `.env` credentials.

Never hardcode platform credentials. Always read from `process.env`.

### Prisma

- Use the singleton from `src/utils/db.ts`, not `new PrismaClient()`.
- Never use `deleteMany` without a `where` clause.
- Migrations: `npm run db:migrate` (dev), `prisma migrate deploy` (prod).

### Error responses

Consistent shape across all routes:

```typescript
// Success
res.json({ data })

// Error
res.status(400).json({ error: 'Human-readable message' })
```

Never expose stack traces or internal error details in responses.

---

## TypeScript

- No `any`. Use `unknown` and narrow with guards if type is genuinely unknown.
- All shared types live in `frontend/src/types/index.ts`. Do not duplicate type definitions between frontend and backend — if a type needs to be shared, define it in the frontend types file and import from there, or keep backend types co-located with their Prisma models.
- Run `npx tsc --noEmit` before considering frontend work complete.

---

## Git hygiene

- Never commit `.env` files.
- `backend/.env.example` must stay up to date when new env vars are added.
- `src/components/ui/` files should not be committed with manual edits — regenerate via shadcn CLI instead.
