import { Router, Request, Response } from 'express';
import { checkAndSetSignature } from '../config/redis';
import { enqueueTransactions, batchRegistry } from '../services/worker';
import { SignedTransaction, IngestionResult } from '../types';

const router = Router();

/**
 * POST /api/v1/reconciliation/batch
 * Receives a batch of signed offline payment slips from a merchant's sync client.
 * Employs a high-throughput architecture with two primary phases:
 * 
 * Phase A (Immediate Ingestion Filter):
 *   Checks each signature against Redis (using atomic SETNX). Replays are immediately
 *   filtered out to shield the PostgreSQL layer from unnecessary database connection depletion.
 * 
 * Phase B (Asynchronous Queue Ingestion):
 *   Hands off non-replayed, valid signatures to a background processing queue.
 *   Returns a 202 Accepted response immediately with a batch ID.
 */
router.post('/batch', async (req: Request, res: Response): Promise<void> => {
  const { transactions } = req.body;

  if (!transactions || !Array.isArray(transactions)) {
    res.status(400).json({ error: 'Payload must contain a "transactions" array' });
    return;
  }

  const batchId = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2);
  const results: IngestionResult[] = [];
  const enqueueList: SignedTransaction[] = [];

  console.log(`📥 Received reconciliation batch ${batchId} containing ${transactions.length} transactions.`);

  // PHASE A: Immediate Ingestion Filter (Redis IDEMPOTENCY check)
  for (const tx of transactions) {
    // Validate request structure
    if (
      !tx.senderPublicKey ||
      !tx.receiverPublicKey ||
      !tx.amount ||
      tx.monotonicCounter === undefined ||
      !tx.digitalSignature
    ) {
      results.push({
        signature: tx.digitalSignature || 'UNKNOWN',
        status: 'COLLISION_REJECTED',
        reason: 'Malformed transaction structure: missing parameters',
      });
      continue;
    }

    // Atomic replay protection check
    const isNewSignature = await checkAndSetSignature(tx.digitalSignature);

    if (!isNewSignature) {
      // Replay attack identified: log and isolate to prevent database load
      console.warn('\x1b[33m%s\x1b[0m', `⚠️  REPLAY FILTER BLOCK: Signature ${tx.digitalSignature.substring(0, 15)}... already processed.`);
      results.push({
        signature: tx.digitalSignature,
        status: 'REPLAY_REJECTED',
        reason: 'Replay prevention: Transaction signature has already been processed',
      });
    } else {
      // Signature is unique, queue it for full database processing
      enqueueList.push(tx);
    }
  }

  // PHASE B: Asynchronous Queue Ingestion
  if (enqueueList.length > 0) {
    enqueueTransactions(batchId, enqueueList);
  }

  // Combine instant rejection results with queue information for the tracking record
  const batch = batchRegistry.get(batchId);
  if (batch) {
    // Incorporate the Phase A instantly rejected records into the batch's final result records
    batch.results.push(
      ...results.map((r) => ({
        signature: r.signature,
        status: r.status as any,
        reason: r.reason,
      }))
    );
    batch.failedCount += results.length;
  }

  // Respond immediately with 202 Accepted and progress stats
  res.status(202).json({
    message: 'Reconciliation batch accepted for processing',
    batchId,
    stats: {
      totalReceived: transactions.length,
      filteredReplays: results.filter(r => r.status === 'REPLAY_REJECTED').length,
      enqueuedForSettlement: enqueueList.length,
    },
    instantRejections: results,
  });
});

/**
 * GET /api/v1/reconciliation/batch/:batchId
 * Retrieves the processing status and results of a submitted settlement batch.
 */
router.get('/batch/:batchId', (req: Request, res: Response): void => {
  const { batchId } = req.params;
  const batch = batchRegistry.get(batchId);

  if (!batch) {
    res.status(404).json({ error: `Batch status not found for batch ID: ${batchId}` });
    return;
  }

  res.status(200).json({
    batchId: batch.batchId,
    status: batch.processedCount === batch.totalTransactions ? 'COMPLETED' : 'PROCESSING',
    progress: `${batch.processedCount}/${batch.totalTransactions}`,
    successful: batch.successfulCount,
    failed: batch.failedCount,
    results: batch.results,
    completedAt: batch.completedAt,
  });
});

export default router;
