import { Router, Request, Response } from 'express';
import { runTransaction, TransactionClient } from '../config/db';

const router = Router();

/**
 * POST /api/v1/wallet/freeze-lock
 * Moves funds from a user's online_balance to their escrow_offline_allowance.
 * This guarantees the funds are locked online and can only be settled later
 * using signed offline payment slips.
 * 
 * Request Body:
 * {
 *   "publicKey": "string",
 *   "amount": number
 * }
 */
router.post('/freeze-lock', async (req: Request, res: Response): Promise<void> => {
  const { publicKey, amount } = req.body;

  // Validation
  if (!publicKey || typeof publicKey !== 'string') {
    res.status(400).json({ error: 'Missing or invalid publicKey parameter' });
    return;
  }

  if (amount === undefined || typeof amount !== 'number' || amount <= 0) {
    res.status(400).json({ error: 'Amount must be a positive number greater than 0' });
    return;
  }

  try {
    const result = await runTransaction(async (dbClient: TransactionClient) => {
      // 1. Fetch user data within transaction (can lock row if needed)
      const user = await dbClient.getUser(publicKey);

      if (!user) {
        throw new Error('User wallet not registered in the system');
      }

      // 2. Validate online balance sufficiency
      if (user.onlineBalance < amount) {
        throw new Error(`Insufficient online balance. Required: $${amount}, Available: $${user.onlineBalance}`);
      }

      // 3. Calculate new balances
      const newOnlineBalance = user.onlineBalance - amount;
      const newEscrowAllowance = user.escrowOfflineAllowance + amount;

      // 4. Update balances in database
      await dbClient.updateUserBalances(publicKey, newOnlineBalance, newEscrowAllowance);

      return {
        publicKey,
        onlineBalance: newOnlineBalance,
        escrowOfflineAllowance: newEscrowAllowance,
      };
    });

    console.log('\x1b[36m%s\x1b[0m', `🔒 FREEZE-LOCK SUCCESS: Locked $${amount} for public key: ${publicKey.substring(0, 30)}...`);

    res.status(200).json({
      message: 'Funds successfully locked in offline escrow allowance',
      data: result,
    });
  } catch (error: any) {
    console.error(`Freeze-lock transaction rolled back: ${error.message}`);
    res.status(400).json({
      error: 'Freeze-lock allocation failed',
      reason: error.message,
    });
  }
});

export default router;
