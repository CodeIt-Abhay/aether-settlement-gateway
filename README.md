# Aether Financial Settlement Gateway

Aether is a production-grade, highly secure offline-to-online and offline-to-offline financial settlement gateway core service. It safely processes asynchronous P2P transaction slips using Ed25519 asymmetric signatures, monotonic counters, and double-spend/replay mitigation patterns.

## Technical Architecture

- **Primary Stack**: Node.js, TypeScript, Express.
- **Database Layer**: PostgreSQL (handles ledger updates inside ACID transactions with strict `SELECT ... FOR UPDATE` write-locks on sequences).
- **Cache Layer**: Redis (provides O(1) atomic check-and-set idempotency filter for incoming transaction signatures to prevent database query spamming).
- **Cryptographic Engine**: Native Node.js `crypto` using **Ed25519** curve signatures.
- **Background Worker**: Asynchronous queue consumer that handles ledger settlement transactions sequentially.

---

## Directory Structure

```
aether/
├── docker-compose.yml        # PostgreSQL & Redis container orchestration
├── package.json              # App dependencies & scripts
├── tsconfig.json             # TypeScript compiler settings
├── schema.sql                # Database migration schemas & indexes
├── simulate_offline.ts       # Self-contained simulation & verification runner
└── src/
    ├── app.ts                # Express application setup
    ├── server.ts             # Service entry point and client setup
    ├── config/
    │   ├── db.ts             # PostgreSQL client pool & mock fallback engine
    │   └── redis.ts          # Redis client & mock fallback cache
    ├── services/
    │   ├── crypto.ts         # Ed25519 keys, serializing, signing & verification
    │   └── worker.ts         # Asynchronous settlement worker & batch registry
    ├── routes/
    │   ├── wallet.ts         # API routes for /api/v1/wallet/freeze-lock
    │   └── reconciliation.ts # API routes for batch upload & batch status check
    └── types/
        └── index.ts          # Centralized type definitions
```

---

## Setup & Running Locally

### Option A: Running with local PostgreSQL & Redis
1. Ensure Docker is running.
2. Spin up the infrastructure containers:
   ```bash
   docker-compose up -d
   ```
3. Initialize the database schema:
   Apply `schema.sql` to your PostgreSQL database.
4. Run the API server:
   ```bash
   npm install
   npm run dev
   ```

### Option B: Running the Simulation (Self-Contained out-of-the-box)
The application includes a fallback mock engine that automatically engages if PostgreSQL or Redis connections fail, or if `MOCK_INFRA=true` is set. This enables full local validation without setting up databases.

To trigger the end-to-end simulation runner:
```bash
npm install
npm run simulate
```

The simulation runner will:
1. Initialize the mock database.
2. Pre-seed two wallets: **Alice** ($500.00 online) and **Bob** ($100.00 online).
3. Execute `/api/v1/wallet/freeze-lock` to transfer $250.00 of Alice's online balance to offline escrow.
4. Generate 3 chronological, signed offline slips from Alice to Bob (Counters 1, 2, 3) totaling $225.00.
5. Generate 1 fraudulent double-spend attempt reusing Counter 2 to Charlie.
6. Generate 1 network replay attempt re-submitting Slip 1.
7. Send the batch to `/api/v1/reconciliation/batch`.
8. Verify that the replay is blocked instantly by Redis (Phase A), the double-spend is blocked by Postgres lock check and composite key constraints (Phase C), and valid slips are settled correctly.
