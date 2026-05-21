import { runTransaction, TransactionClient } from '../config/db';
import { verifyTransaction } from './crypto';
import { SignedTransaction, JournalStatus } from '../types';

// In-Memory Queue for asynchronous background processing
const transactionQueue: SignedTransaction[] = [];
let isProcessing = false;

// Batch tracking map to allow APIs to retrieve settlement reports
export interface BatchStatus {
  batchId: string;
  totalTransactions: number;
  processedCount: number;
  successfulCount: number;
  failedCount: number;
  results: Array<{
    signature: string;
    status: JournalStatus;
    reason?: string;
  }>;
  completedAt?: Date;
}

export const batchRegistry = new Map<string, BatchStatus>();

/**
 * Adds a collection of verified transactions to the worker queue.
 * Updates the batch status tracking registry.
 */
export function enqueueTransactions(batchId: string, transactions: SignedTransaction[]) {
  batchRegistry.set(batchId, {
    batchId,
    totalTransactions: transactions.length,
    processedCount: 0,
    successfulCount: 0,
    failedCount: 0,
    results: [],
  });

  // Append batch metadata reference on the transactions for worker processing
  for (const tx of transactions) {
    (tx as any).batchId = batchId;
    transactionQueue.push(tx);
  }

  // Kickstart processing if idle
  triggerQueueProcessing();
}

/**
 * Triggers the queue processor. Uses microtask queue scheduling to run asynchronously.
 */
function triggerQueueProcessing() {
  if (isProcessing) return;
  isProcessing = true;
  
  setImmediate(async () => {
    try {
      await processQueue();
    } finally {
      isProcessing = false;
    }
  });
}

/**
 * Worker loop that pulls tasks from the queue and processes them.
 * Processes transactions sequentially to simulate an asynchronous consumer queue.
 */
async function processQueue() {
  while (transactionQueue.length > 0) {
    const tx = transactionQueue.shift();
    if (!tx) continue;

    const batchId = (tx as any).batchId;
    await processTransaction(tx, batchId);
  }
}

/**
 * Processes a single transaction in an absolute ACID-isolated database transaction block.
 * Implements strict security validations and updates ledger records.
 */
async function processTransaction(tx: SignedTransaction, batchId: string) {
  const resultStatus: { status: JournalStatus; reason?: string } = {
    status: 'COLLISION_REJECTED',
  };

  try {
    // Execute ACID-isolated database transaction
    await runTransaction(async (dbClient: TransactionClient) => {
      // 1. Verify Cryptographic validity of signature
      const isSignatureValid = verifyTransaction(
        tx.senderPublicKey,
        {
          senderPublicKey: tx.senderPublicKey,
          receiverPublicKey: tx.receiverPublicKey,
          amount: tx.amount,
        },
        tx.monotonicCounter,
        tx.digitalSignature
      );

      if (!isSignatureValid) {
        resultStatus.status = 'COLLISION_REJECTED';
        resultStatus.reason = 'CRITICAL_SECURITY_BREACH: Invalid digital signature';
        
        // Log critical cryptographic forgery
        console.error('\x1b[41m%s\x1b[0m', `🚨 FRAUD ALERT [Invalid Signature]: Transaction signature verification failed!`);
        console.error(JSON.stringify(tx, null, 2));

        // Insert into database journal as collision/reject to create audit trail
        await dbClient.insertJournal({
          senderPublicKey: tx.senderPublicKey,
          receiverPublicKey: tx.receiverPublicKey,
          amount: tx.amount,
          monotonicCounter: tx.monotonicCounter,
          digitalSignature: tx.digitalSignature,
          status: 'COLLISION_REJECTED',
        });
        return;
      }

      // 2. Query and lock tracker row to prevent race conditions (Double Spend prevention)
      // Retrieves `last_settled_counter` with a SELECT FOR UPDATE row-level write lock.
      const lastSettledCounter = await dbClient.getAndLockTracker(tx.senderPublicKey);

      if (lastSettledCounter === null) {
        resultStatus.status = 'COLLISION_REJECTED';
        resultStatus.reason = 'Sender wallet tracker record not found';
        
        await dbClient.insertJournal({
          senderPublicKey: tx.senderPublicKey,
          receiverPublicKey: tx.receiverPublicKey,
          amount: tx.amount,
          monotonicCounter: tx.monotonicCounter,
          digitalSignature: tx.digitalSignature,
          status: 'COLLISION_REJECTED',
        });
        return;
      }

      // 3. Monotonic Counter Validation (Neutralizes Rollbacks and Counter Double-Spends)
      if (tx.monotonicCounter <= lastSettledCounter) {
        resultStatus.status = 'COLLISION_REJECTED';
        resultStatus.reason = `Monotonic counter (${tx.monotonicCounter}) is not strictly greater than last settled counter (${lastSettledCounter})`;
        
        // Log double spend / rollback attempt
        console.error('\x1b[41m%s\x1b[0m', `🚨 FRAUD ALERT [Counter Collision]: Double-spend attempt detected!`);
        console.error(`Sender: ${tx.senderPublicKey.substring(0, 30)}...`);
        console.error(`Attempted Counter: ${tx.monotonicCounter} (Last Settled: ${lastSettledCounter})`);
        
        await dbClient.insertJournal({
          senderPublicKey: tx.senderPublicKey,
          receiverPublicKey: tx.receiverPublicKey,
          amount: tx.amount,
          monotonicCounter: tx.monotonicCounter,
          digitalSignature: tx.digitalSignature,
          status: 'COLLISION_REJECTED',
        });
        return;
      }

      // 4. Fetch Sender Balance and Verify Escrow Allowance
      const senderBalances = await dbClient.getUser(tx.senderPublicKey);
      const receiverBalances = await dbClient.getUser(tx.receiverPublicKey);

      if (!senderBalances) {
        resultStatus.status = 'COLLISION_REJECTED';
        resultStatus.reason = 'Sender account not found in system';
        return;
      }

      if (!receiverBalances) {
        resultStatus.status = 'COLLISION_REJECTED';
        resultStatus.reason = 'Receiver account not found in system';
        return;
      }

      // Safeguard: Check if amount exceeds the sender's escrow allowance allocated online
      if (senderBalances.escrowOfflineAllowance < tx.amount) {
        resultStatus.status = 'COLLISION_REJECTED';
        resultStatus.reason = `Overdraft attempt: transaction amount (${tx.amount}) exceeds escrow offline allowance (${senderBalances.escrowOfflineAllowance})`;
        
        console.error('\x1b[41m%s\x1b[0m', `🚨 FRAUD ALERT [Escrow Overdraft]: Sender attempted to spend more than escrow allowance!`);
        console.error(`Sender Allowance: ${senderBalances.escrowOfflineAllowance}, Requested: ${tx.amount}`);

        await dbClient.insertJournal({
          senderPublicKey: tx.senderPublicKey,
          receiverPublicKey: tx.receiverPublicKey,
          amount: tx.amount,
          monotonicCounter: tx.monotonicCounter,
          digitalSignature: tx.digitalSignature,
          status: 'COLLISION_REJECTED',
        });
        return;
      }

      // 5. Apply Changes - Transaction is Valid and Secure
      // A: Update the monotonic counter
      await dbClient.updateTracker(tx.senderPublicKey, tx.monotonicCounter);

      // B: Move funds from sender escrow allowance to receiver online balance
      const newSenderEscrow = senderBalances.escrowOfflineAllowance - tx.amount;
      await dbClient.updateUserBalances(
        tx.senderPublicKey,
        senderBalances.onlineBalance, // Online balance remains untouched during offline settle
        newSenderEscrow
      );

      const newReceiverOnline = receiverBalances.onlineBalance + tx.amount;
      await dbClient.updateUserBalances(
        tx.receiverPublicKey,
        newReceiverOnline,
        receiverBalances.escrowOfflineAllowance // Receiver escrow remains untouched
      );

      // C: Record as SETTLED in journal
      await dbClient.insertJournal({
        senderPublicKey: tx.senderPublicKey,
        receiverPublicKey: tx.receiverPublicKey,
        amount: tx.amount,
        monotonicCounter: tx.monotonicCounter,
        digitalSignature: tx.digitalSignature,
        status: 'SETTLED',
      });

      resultStatus.status = 'SETTLED';
      console.log('\x1b[32m%s\x1b[0m', `✅ SETTLED transaction: Counter ${tx.monotonicCounter} | Amount: $${tx.amount}`);
    });
  } catch (error: any) {
    // Catch database constraints error (e.g. unique constraint 23505 on (sender, counter))
    if (error.code === '23505') {
      resultStatus.status = 'COLLISION_REJECTED';
      resultStatus.reason = 'Database integrity violation: Counter or Signature already registered in ledger journal';
      
      console.error('\x1b[41m%s\x1b[0m', `🚨 CRITICAL INTEGRITY EVENT: Unique constraint block triggered in database transaction rollback!`);
      console.error(`Message: ${error.message}`);
    } else {
      resultStatus.status = 'COLLISION_REJECTED';
      resultStatus.reason = `Database Error: ${error.message}`;
      console.error(`Unexpected transaction settlement error:`, error);
    }
  }

  // Update batch registration tracking report
  const batch = batchRegistry.get(batchId);
  if (batch) {
    batch.processedCount += 1;
    if (resultStatus.status === 'SETTLED') {
      batch.successfulCount += 1;
    } else {
      batch.failedCount += 1;
    }
    batch.results.push({
      signature: tx.digitalSignature,
      status: resultStatus.status,
      reason: resultStatus.reason,
    });

    if (batch.processedCount === batch.totalTransactions) {
      batch.completedAt = new Date();
      console.log('\x1b[35m%s\x1b[0m', `🏁 Batch ${batchId} processing completed. Success: ${batch.successfulCount}/${batch.totalTransactions}`);
    }
  }
}
