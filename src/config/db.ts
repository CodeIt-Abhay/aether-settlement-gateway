import { Pool, PoolClient } from 'pg';
import * as dotenv from 'dotenv';

dotenv.config();

// Standard PostgreSQL configuration
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432'),
  user: process.env.DB_USER || 'aether_user',
  password: process.env.DB_PASSWORD || 'aether_password',
  database: process.env.DB_NAME || 'aether',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

export let isMock = false;

// --- IN-MEMORY MOCK DATABASE STATE (ACID Simulation Fallback) ---
export interface MockDbState {
  users: Map<string, {
    id: string;
    publicKey: string;
    onlineBalance: number;
    escrowOfflineAllowance: number;
  }>;
  monotonicTrackers: Map<string, number>;
  settledJournal: Array<{
    id: string;
    senderPublicKey: string;
    receiverPublicKey: string;
    amount: number;
    monotonicCounter: number;
    digitalSignature: string;
    status: 'SETTLED' | 'COLLISION_REJECTED' | 'REPLAY_REJECTED';
    createdAt: Date;
  }>;
}

export const mockState: MockDbState = {
  users: new Map(),
  monotonicTrackers: new Map(),
  settledJournal: [],
};

// Seed helper for mocking
export function seedMockUser(publicKey: string, onlineBalance: number, escrowAllowance = 0) {
  const id = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2);
  mockState.users.set(publicKey, {
    id,
    publicKey,
    onlineBalance,
    escrowOfflineAllowance: escrowAllowance,
  });
  mockState.monotonicTrackers.set(publicKey, 0);
}

// Check database connection and decide mode
export async function initializeDatabase() {
  if (process.env.MOCK_INFRA === 'true') {
    isMock = true;
    console.log('\x1b[33m%s\x1b[0m', '⚠️  MOCK_INFRA is set to true. Running with Aether In-Memory Mock Engine.');
    return;
  }

  try {
    const client = await pool.connect();
    client.release();
    console.log('\x1b[32m%s\x1b[0m', '✅ Successfully connected to PostgreSQL.');
  } catch (error: any) {
    isMock = true;
    console.log('\x1b[33m%s\x1b[0m', '⚠️  PostgreSQL connection failed. Falling back to Aether In-Memory Mock Engine.');
    console.log(`Connection error details: ${error.message}`);
  }
}

// Unified Query Interface
export async function query(text: string, params?: any[]) {
  if (isMock) {
    throw new Error('Direct query not supported in Mock Mode. Use mock transactions or helper methods.');
  }
  return pool.query(text, params);
}

// Database Transaction Runner supporting PostgreSQL & Mock Fallback
export async function runTransaction<T>(
  callback: (client: TransactionClient) => Promise<T>
): Promise<T> {
  if (!isMock) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const txClient = new PgTransactionClient(client);
      const result = await callback(txClient);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } else {
    // In-Memory Transaction implementation:
    // Create a snapshot of the state to rollback to in case of failure
    const snapshotUsers = new Map(
      Array.from(mockState.users.entries()).map(([k, v]) => [k, { ...v }])
    );
    const snapshotTrackers = new Map(mockState.monotonicTrackers);
    const snapshotJournalLength = mockState.settledJournal.length;

    const txClient = new MockTransactionClient();
    try {
      const result = await callback(txClient);
      // If we reach here without error, commit the changes accumulated in the MockTransactionClient
      txClient.commitToGlobal();
      return result;
    } catch (error) {
      // Rollback: Restore from snapshots
      mockState.users = snapshotUsers;
      mockState.monotonicTrackers = snapshotTrackers;
      mockState.settledJournal = mockState.settledJournal.slice(0, snapshotJournalLength);
      throw error;
    }
  }
}

// Interface representing the transaction client
export interface TransactionClient {
  getUser(publicKey: string): Promise<{ onlineBalance: number; escrowOfflineAllowance: number } | null>;
  updateUserBalances(publicKey: string, onlineBalance: number, escrowAllowance: number): Promise<void>;
  getAndLockTracker(publicKey: string): Promise<number | null>;
  updateTracker(publicKey: string, counter: number): Promise<void>;
  insertJournal(record: {
    senderPublicKey: string;
    receiverPublicKey: string;
    amount: number;
    monotonicCounter: number;
    digitalSignature: string;
    status: 'SETTLED' | 'COLLISION_REJECTED' | 'REPLAY_REJECTED';
  }): Promise<void>;
}

// Real PostgreSQL implementation
class PgTransactionClient implements TransactionClient {
  constructor(private client: PoolClient) {}

  async getUser(publicKey: string) {
    const res = await this.client.query(
      'SELECT online_balance, escrow_offline_allowance FROM users WHERE public_key = $1',
      [publicKey]
    );
    if (res.rowCount === 0) return null;
    return {
      onlineBalance: parseFloat(res.rows[0].online_balance),
      escrowOfflineAllowance: parseFloat(res.rows[0].escrow_offline_allowance),
    };
  }

  async updateUserBalances(publicKey: string, onlineBalance: number, escrowAllowance: number) {
    await this.client.query(
      'UPDATE users SET online_balance = $1, escrow_offline_allowance = $2 WHERE public_key = $3',
      [onlineBalance, escrowAllowance, publicKey]
    );
  }

  async getAndLockTracker(publicKey: string) {
    // Acquire explicit Row-Level Write Lock (FOR UPDATE)
    const res = await this.client.query(
      'SELECT last_settled_counter FROM monotonic_trackers WHERE public_key = $1 FOR UPDATE',
      [publicKey]
    );
    if (res.rowCount === 0) return null;
    return res.rows[0].last_settled_counter;
  }

  async updateTracker(publicKey: string, counter: number) {
    await this.client.query(
      'UPDATE monotonic_trackers SET last_settled_counter = $1, updated_at = NOW() WHERE public_key = $2',
      [counter, publicKey]
    );
  }

  async insertJournal(record: {
    senderPublicKey: string;
    receiverPublicKey: string;
    amount: number;
    monotonicCounter: number;
    digitalSignature: string;
    status: 'SETTLED' | 'COLLISION_REJECTED' | 'REPLAY_REJECTED';
  }) {
    await this.client.query(
      `INSERT INTO settled_journal 
       (sender_public_key, receiver_public_key, amount, monotonic_counter, digital_signature, status) 
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        record.senderPublicKey,
        record.receiverPublicKey,
        record.amount,
        record.monotonicCounter,
        record.digitalSignature,
        record.status,
      ]
    );
  }
}

// In-Memory implementation simulating operations & locks
class MockTransactionClient implements TransactionClient {
  private localUsers: Map<string, { id: string; publicKey: string; onlineBalance: number; escrowOfflineAllowance: number }> = new Map();
  private localTrackers: Map<string, number> = new Map();
  private localJournalInserts: Array<{
    id: string;
    senderPublicKey: string;
    receiverPublicKey: string;
    amount: number;
    monotonicCounter: number;
    digitalSignature: string;
    status: 'SETTLED' | 'COLLISION_REJECTED' | 'REPLAY_REJECTED';
    createdAt: Date;
  }> = [];

  constructor() {
    // Copy state locally for transaction isolation
    mockState.users.forEach((v, k) => this.localUsers.set(k, { ...v }));
    mockState.monotonicTrackers.forEach((v, k) => this.localTrackers.set(k, v));
  }

  async getUser(publicKey: string) {
    const user = this.localUsers.get(publicKey);
    if (!user) return null;
    return {
      onlineBalance: user.onlineBalance,
      escrowOfflineAllowance: user.escrowOfflineAllowance,
    };
  }

  async updateUserBalances(publicKey: string, onlineBalance: number, escrowAllowance: number) {
    const user = this.localUsers.get(publicKey);
    if (!user) throw new Error(`User not found: ${publicKey}`);
    user.onlineBalance = onlineBalance;
    user.escrowOfflineAllowance = escrowAllowance;
  }

  async getAndLockTracker(publicKey: string) {
    // In-memory simulation of "FOR UPDATE" row lock:
    // We fetch from our tracker state. Since Node.js event loop is single-threaded,
    // synchronous execution isolates code execution blocks. Under concurrency, we ensure
    // sequential execution of transactions through the worker queue.
    const tracker = this.localTrackers.get(publicKey);
    if (tracker === undefined) return null;
    return tracker;
  }

  async updateTracker(publicKey: string, counter: number) {
    this.localTrackers.set(publicKey, counter);
  }

  async insertJournal(record: {
    senderPublicKey: string;
    receiverPublicKey: string;
    amount: number;
    monotonicCounter: number;
    digitalSignature: string;
    status: 'SETTLED' | 'COLLISION_REJECTED' | 'REPLAY_REJECTED';
  }) {
    // Check composite unique constraint manually: unique(sender_public_key, monotonic_counter)
    // Scan both global journal and local uncommitted inserts
    const isDuplicate = 
      mockState.settledJournal.some(j => j.senderPublicKey === record.senderPublicKey && j.monotonicCounter === record.monotonicCounter) ||
      this.localJournalInserts.some(j => j.senderPublicKey === record.senderPublicKey && j.monotonicCounter === record.monotonicCounter);
    
    if (isDuplicate) {
      // Simulate Database unique constraint breach (PostgreSQL Error Code 23505)
      const err = new Error(`duplicate key value violates unique constraint "unique_sender_counter"`);
      (err as any).code = '23505';
      throw err;
    }

    // Check unique signature constraint
    const isSigDuplicate =
      mockState.settledJournal.some(j => j.digitalSignature === record.digitalSignature) ||
      this.localJournalInserts.some(j => j.digitalSignature === record.digitalSignature);

    if (isSigDuplicate) {
      const err = new Error(`duplicate key value violates unique constraint "unique_signature"`);
      (err as any).code = '23505';
      throw err;
    }

    const id = Math.random().toString(36).substring(2);
    this.localJournalInserts.push({
      id,
      ...record,
      createdAt: new Date(),
    });
  }

  // Commit accumulated mutations to the global state
  commitToGlobal() {
    this.localUsers.forEach((v, k) => mockState.users.set(k, v));
    this.localTrackers.forEach((v, k) => mockState.monotonicTrackers.set(k, v));
    this.localJournalInserts.forEach(j => mockState.settledJournal.push(j));
  }
}
