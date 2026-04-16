# Flow Accounts

Internal tool for social media managers to connect, monitor, and publish content across multiple platforms (Facebook, Instagram, YouTube) from a single dashboard.

## Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18 + TypeScript + Vite + TailwindCSS + shadcn/ui (base-nova) |
| Backend | Node.js + Express + TypeScript |
| Database | PostgreSQL (Prisma ORM) |
| Queue | Redis + BullMQ |
| Auth | JWT (internal users) + OAuth 2.0 (platform connections) |
| Token storage | AES-256-GCM encrypted in DB |

## Prerequisites

- Node.js 20+
- Docker + Docker Compose

## Quick start

**1. Start infrastructure**

```bash
docker compose up -d
```

**2. Configure backend**

```bash
cp backend/.env.example backend/.env
```

Edit `backend/.env`:

```env
FACEBOOK_APP_ID=your_app_id
FACEBOOK_APP_SECRET=your_app_secret
GOOGLE_CLIENT_ID=your_client_id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your_client_secret
OAUTH_MODE=real          # or "mock" to skip real OAuth during dev
ENCRYPTION_KEY=...       # 32-char random string
JWT_SECRET=...           # 32-char random string
JWT_REFRESH_SECRET=...   # 32-char random string
```

**3. Run migrations + seed**

```bash
cd backend
npm install
npm run db:migrate       # runs Prisma migrations
npm run db:seed          # creates first ADMIN user (admin@flow.local / admin123)
```

**4. Start dev servers**

```bash
# backend (port 4000)
cd backend && npm run dev

# frontend (port 5173) — separate terminal
cd frontend && npm install && npm run dev
```

Open [http://localhost:5173](http://localhost:5173) and log in with `admin@flow.local` / `admin123`.

## OAuth callback URLs

Register these in your developer consoles before connecting accounts:

| Platform | Callback URL |
|----------|-------------|
| Facebook / Instagram | `http://localhost:4000/api/oauth/callback/facebook` |
| YouTube | `http://localhost:4000/api/oauth/callback/youtube` |

## Project structure

```
flow-accounts/
├── docker-compose.yml
├── backend/
│   ├── prisma/
│   │   └── schema.prisma
│   └── src/
│       ├── index.ts              # Express entry point
│       ├── middleware/
│       │   └── auth.ts           # JWT + RBAC middleware
│       ├── routes/
│       │   ├── auth.ts           # POST /auth/login|register|refresh, GET /auth/me
│       │   ├── oauth.ts          # GET /oauth/connect/:platform, /oauth/callback/:platform
│       │   ├── accounts.ts       # GET /accounts, /accounts/:id
│       │   ├── publish.ts        # POST /publish, /publish/:id/retry/:accountId
│       │   └── audit.ts          # GET /audit (admin only)
│       ├── services/
│       │   ├── auditLog.ts
│       │   ├── oauthProviders/   # facebook.ts, youtube.ts, mock.ts
│       │   └── publishers/       # facebook.ts, instagram.ts, youtube.ts
│       ├── jobs/
│       │   └── tokenRefresh.ts   # BullMQ: refreshes expiring tokens every 30 min
│       └── utils/
│           ├── db.ts             # Prisma singleton
│           └── encryption.ts     # AES-256-GCM encrypt/decrypt
└── frontend/
    └── src/
        ├── components/
        │   ├── ui/               # shadcn/ui generated components (do not edit manually)
        │   ├── shared/           # PageHeader, EmptyState, LoadingState, StatusBadge
        │   ├── platform/         # PlatformIcon, PlatformLabel
        │   └── layout/           # AppLayout, AppSidebar
        ├── hooks/
        │   ├── useAccounts.ts
        │   ├── usePublish.ts
        │   └── useAudit.ts
        ├── pages/
        │   ├── Login/
        │   ├── Dashboard/        # DashboardAccountCard, PlatformSection
        │   ├── Accounts/         # AccountRow, ConnectPanel
        │   ├── Upload/           # AccountPicker, PublishResultItem
        │   └── Audit/            # AuditTable
        ├── lib/
        │   ├── api.ts            # fetch wrapper with JWT + auto-refresh
        │   ├── store.ts          # Zustand auth store
        │   └── utils.ts          # cn(), formatNumber(), formatDate()
        └── types/
            └── index.ts          # Shared TypeScript types
```

## RBAC

| Role | Connect accounts | View dashboard | Upload/publish | Audit log |
|------|:---:|:---:|:---:|:---:|
| ADMIN | ✅ | ✅ | ✅ | ✅ |
| EDITOR | ❌ | ✅ | ✅ | ❌ |
| VIEWER | ❌ | ✅ | ❌ | ❌ |

## Publish model

Publish is best-effort: each platform is attempted independently. A failure on one does not block others. The UI shows per-platform status and allows manual retry on failed accounts.

```json
{
  "post_id": "uuid",
  "results": {
    "account_id_1": { "status": "success", "platformPostId": "123" },
    "account_id_2": { "status": "failed",  "error": "quota_exceeded" }
  }
}
```

## Docker commands

```bash
docker compose up -d          # start
docker compose down           # stop
docker compose down -v        # stop + wipe data
docker compose logs -f        # tail logs
```
