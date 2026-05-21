import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { signTransaction } from './src/services/crypto';

const PORT = 3000;
const BASE_URL = `http://localhost:${PORT}`;

async function runLiveSimulation() {
  console.log('\n\x1b[36m==================================================================\x1b[0m');
  console.log('\x1b[36m             AETHER LIVE FINANCIAL SETTLEMENT SIMULATION           \x1b[0m');
  console.log('\x1b[36m==================================================================\x1b[0m\n');

  // Load the seeded keys
  const keysDir = path.join(__dirname, 'keys');
  if (!fs.existsSync(path.join(keysDir, 'alice_private.pem'))) {
    console.error('❌ Keys not found. Please run "npm run seed" first to generate them.');
    return;
  }

  const alicePublicKey = fs.readFileSync(path.join(keysDir, 'alice_public.pem'), 'utf-8');
  const alicePrivateKey = fs.readFileSync(path.join(keysDir, 'alice_private.pem'), 'utf-8');
  const bobPublicKey = fs.readFileSync(path.join(keysDir, 'bob_public.pem'), 'utf-8');
  
  // Generate a temporary keypair for Charlie (the third party receiving a double-spend attempt)
  const charlieKeyPair = crypto.generateKeyPairSync('ed25519');
  const charliePublicKey = charlieKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  try {
    // 1. Phase 1: Allocation Phase (freeze-lock)
    // Alice moves $250.00 from her online_balance to escrow_offline_allowance
    console.log('🔒 Step 1: Performing online allocation (Freeze-Lock) for Alice...');
    const freezeResponse = await fetch(`${BASE_URL}/api/v1/wallet/freeze-lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        publicKey: alicePublicKey,
        amount: 250.00,
      }),
    });

    const freezeResult = await freezeResponse.json() as any;
    console.log('Online freeze-lock allocation response status:', freezeResponse.status);
    console.log('Result:', JSON.stringify(freezeResult, null, 2));

    if (freezeResponse.status !== 200) {
      console.error('❌ Freeze-Lock failed. Cannot continue simulation.');
      return;
    }

    // 2. Phase 2: Offline Transaction Generation
    console.log('\n📱 Step 2: Simulating Alice generating transactions offline...');

    // Slip 1 (Valid): Counter = 1, Alice sends $50.00 to Bob
    const payload1 = { senderPublicKey: alicePublicKey, receiverPublicKey: bobPublicKey, amount: 50.00 };
    const sig1 = signTransaction(alicePrivateKey, payload1, 1);
    const slip1 = { ...payload1, monotonicCounter: 1, digitalSignature: sig1 };
    console.log(`  [Slip 1] Alice sends $50.00 to Bob | Counter: 1 | Sig: ${sig1.substring(0, 20)}...`);

    // Slip 2 (Valid): Counter = 2, Alice sends $75.00 to Bob
    const payload2 = { senderPublicKey: alicePublicKey, receiverPublicKey: bobPublicKey, amount: 75.00 };
    const sig2 = signTransaction(alicePrivateKey, payload2, 2);
    const slip2 = { ...payload2, monotonicCounter: 2, digitalSignature: sig2 };
    console.log(`  [Slip 2] Alice sends $75.00 to Bob | Counter: 2 | Sig: ${sig2.substring(0, 20)}...`);

    // Slip 3 (Valid): Counter = 3, Alice sends $100.00 to Bob
    const payload3 = { senderPublicKey: alicePublicKey, receiverPublicKey: bobPublicKey, amount: 100.00 };
    const sig3 = signTransaction(alicePrivateKey, payload3, 3);
    const slip3 = { ...payload3, monotonicCounter: 3, digitalSignature: sig3 };
    console.log(`  [Slip 3] Alice sends $100.00 to Bob | Counter: 3 | Sig: ${sig3.substring(0, 20)}...`);

    // Slip 4 (FRAUD - Double Spend): Counter = 2, Alice attempts to double spend counter 2 to Charlie!
    const payload4 = { senderPublicKey: alicePublicKey, receiverPublicKey: charliePublicKey, amount: 60.00 };
    const sig4 = signTransaction(alicePrivateKey, payload4, 2); // REUSES COUNTER 2
    const slip4 = { ...payload4, monotonicCounter: 2, digitalSignature: sig4 };
    console.log(`  [Slip 4] Alice sends $60.00 to Charlie | Counter: 2 (Double Spend!) | Sig: ${sig4.substring(0, 20)}...`);

    // Slip 5 (FRAUD - Replay Attack): Re-submitting exact Slip 1
    const slip5 = { ...slip1 };
    console.log(`  [Slip 5] Replay of Slip 1 | Counter: 1 | Sig: ${sig1.substring(0, 20)}...`);

    // 3. Phase 3: Submit Reconciliation Batch
    const batchPayload = {
      transactions: [slip1, slip2, slip4, slip3, slip5]
    };

    console.log('\n📥 Step 3: Submitting Batch to Reconciliation Sync...');
    const syncResponse = await fetch(`${BASE_URL}/api/v1/reconciliation/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batchPayload),
    });

    const syncResult = await syncResponse.json() as any;
    const batchId = syncResult.batchId;
    console.log('Sync Batch API Response status:', syncResponse.status);
    console.log('Response Payload:', JSON.stringify(syncResult, null, 2));

    // 4. Wait for Asynchronous workers to settle the ledger
    console.log('\n⏳ Step 4: Waiting for background processing queue to finish (1.5 seconds)...');
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // 5. Check Batch Settlement Report
    console.log('\n📊 Step 5: Querying Batch Status and Settlement Log...');
    const statusResponse = await fetch(`${BASE_URL}/api/v1/reconciliation/batch/${batchId}`);
    const statusResult = await statusResponse.json() as any;
    console.log('Batch Settlement Results:', JSON.stringify(statusResult, null, 2));

    console.log('\n\x1b[32m%s\x1b[0m', '✅ Live database simulation completed! Check the logs above to verify that:');
    console.log('  1. Slip 1, 2, 3 were successfully settled (Status: settled).');
    console.log('  2. Slip 5 (Replay) was blocked instantly by Redis (Status: failed - error code REPLAY_ATTACK).');
    console.log('  3. Slip 4 (Double Spend) was blocked by PostgreSQL ACID checks (Status: failed - error code CONFLICTING_COUNTER).');

  } catch (error) {
    console.error('❌ Simulation failed to run against the live server:', error);
  }
}

runLiveSimulation();
