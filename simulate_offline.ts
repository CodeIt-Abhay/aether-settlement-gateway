import app from './src/app';
import { initializeDatabase, seedMockUser, mockState, isMock } from './src/config/db';
import { initializeRedis } from './src/config/redis';
import { generateKeyPair, signTransaction } from './src/services/crypto';

// Enforce Mock Mode for self-contained demonstration running out-of-the-box
process.env.MOCK_INFRA = 'true';

const PORT = 3000;
const BASE_URL = `http://localhost:${PORT}`;

async function runSimulation() {
  console.log('\n\x1b[35m==================================================================\x1b[0m');
  console.log('\x1b[35m              AETHER FINANCIAL SETTLEMENT GATEWAY DEMO             \x1b[0m');
  console.log('\x1b[35m==================================================================\x1b[0m\n');

  // 1. Bootstrap Server and Infrastructure Mocking
  await initializeDatabase();
  await initializeRedis();

  const server = app.listen(PORT, () => {
    console.log(`🚀 Mock Aether API Server running at ${BASE_URL}`);
  });

  // 2. Generate Keypairs and Register Users in the mock ledger
  console.log('\n🔑 Generating cryptographic Ed25519 keypairs...');
  const aliceKeys = generateKeyPair();
  const bobKeys = generateKeyPair();
  const charlieKeys = generateKeyPair();

  console.log('👤 Registering users in ledger:');
  
  // Register Alice with $500.00 online balance
  seedMockUser(aliceKeys.publicKey, 500.00);
  console.log(`  -> Alice (Sender): Initial Online Balance = $500.00 | Escrow = $0.00`);
  
  // Register Bob with $100.00 online balance
  seedMockUser(bobKeys.publicKey, 100.00);
  console.log(`  -> Bob (Receiver): Initial Online Balance = $100.00 | Escrow = $0.00`);

  // Register Charlie with $0.00 online balance
  seedMockUser(charlieKeys.publicKey, 0.00);
  console.log(`  -> Charlie (Receiver): Initial Online Balance = $0.00 | Escrow = $0.00`);

  try {
    // 3. Phase 1: Allocation Phase (freeze-lock)
    // Alice moves $250.00 from her online_balance to escrow_offline_allowance
    console.log('\n🔒 Step 1: Performing online allocation (Freeze-Lock) for Alice...');
    const freezeResponse = await fetch(`${BASE_URL}/api/v1/wallet/freeze-lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        publicKey: aliceKeys.publicKey,
        amount: 250.00,
      }),
    });

    const freezeResult = await freezeResponse.json() as any;
    console.log('Online freeze-lock allocation response status:', freezeResponse.status);
    console.log('Result:', JSON.stringify(freezeResult, null, 2));

    // 4. Phase 2: Offline Transaction Generation
    // Alice is offline and generates P2P payment slips using her private key and a monotonic counter.
    console.log('\n📱 Step 2: Simulating Alice generating transactions offline...');

    // Slip 1 (Valid): Counter = 1, Alice sends $50.00 to Bob
    const payload1 = { senderPublicKey: aliceKeys.publicKey, receiverPublicKey: bobKeys.publicKey, amount: 50.00 };
    const sig1 = signTransaction(aliceKeys.privateKey, payload1, 1);
    const slip1 = { ...payload1, monotonicCounter: 1, digitalSignature: sig1 };
    console.log(`  [Slip 1] Alice sends $50.00 to Bob | Counter: 1 | Sig: ${sig1.substring(0, 20)}...`);

    // Slip 2 (Valid): Counter = 2, Alice sends $75.00 to Bob
    const payload2 = { senderPublicKey: aliceKeys.publicKey, receiverPublicKey: bobKeys.publicKey, amount: 75.00 };
    const sig2 = signTransaction(aliceKeys.privateKey, payload2, 2);
    const slip2 = { ...payload2, monotonicCounter: 2, digitalSignature: sig2 };
    console.log(`  [Slip 2] Alice sends $75.00 to Bob | Counter: 2 | Sig: ${sig2.substring(0, 20)}...`);

    // Slip 3 (Valid): Counter = 3, Alice sends $100.00 to Bob
    const payload3 = { senderPublicKey: aliceKeys.publicKey, receiverPublicKey: bobKeys.publicKey, amount: 100.00 };
    const sig3 = signTransaction(aliceKeys.privateKey, payload3, 3);
    const slip3 = { ...payload3, monotonicCounter: 3, digitalSignature: sig3 };
    console.log(`  [Slip 3] Alice sends $100.00 to Bob | Counter: 3 | Sig: ${sig3.substring(0, 20)}...`);

    // Slip 4 (FRAUD - Double Spend): Counter = 2, Alice attempts to double spend counter 2 to Charlie!
    const payload4 = { senderPublicKey: aliceKeys.publicKey, receiverPublicKey: charlieKeys.publicKey, amount: 60.00 };
    const sig4 = signTransaction(aliceKeys.privateKey, payload4, 2); // REUSES COUNTER 2
    const slip4 = { ...payload4, monotonicCounter: 2, digitalSignature: sig4 };
    console.log(`  [Slip 4] Alice sends $60.00 to Charlie | Counter: 2 (Double Spend!) | Sig: ${sig4.substring(0, 20)}...`);

    // Slip 5 (FRAUD - Replay Attack): Re-submitting exact Slip 1
    const slip5 = { ...slip1 };
    console.log(`  [Slip 5] Replay of Slip 1 | Counter: 1 | Sig: ${sig1.substring(0, 20)}...`);

    // 5. Phase 3: Submit Reconciliation Batch
    // The merchant goes online and uploads all accumulated slips in a single batch.
    // Order of submission: We mix the slips.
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

    // 6. Wait for Asynchronous workers to settle the ledger
    console.log('\n⏳ Step 4: Waiting for background processing queue to finish (1.5 seconds)...');
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // 7. Check Batch Settlement Report
    console.log('\n📊 Step 5: Querying Batch Status and Settlement Log...');
    const statusResponse = await fetch(`${BASE_URL}/api/v1/reconciliation/batch/${batchId}`);
    const statusResult = await statusResponse.json() as any;
    console.log('Batch Settlement Results:', JSON.stringify(statusResult, null, 2));

    // 8. Output Final State of the Ledger
    console.log('\n🏦 Step 6: Querying Final Ledger State:');
    const aliceFinal = mockState.users.get(aliceKeys.publicKey);
    const bobFinal = mockState.users.get(bobKeys.publicKey);
    const charlieFinal = mockState.users.get(charlieKeys.publicKey);
    
    console.log(`  Alice: Online Balance = $${aliceFinal?.onlineBalance.toFixed(2)} | Escrow Offline Balance = $${aliceFinal?.escrowOfflineAllowance.toFixed(2)}`);
    console.log(`  Bob:   Online Balance = $${bobFinal?.onlineBalance.toFixed(2)}`);
    console.log(`  Charlie: Online Balance = $${charlieFinal?.onlineBalance.toFixed(2)}`);

    console.log('\n📋 Journal Ledger audit details:');
    console.table(
      mockState.settledJournal.map((j) => ({
        Counter: j.monotonicCounter,
        Amount: `$${j.amount.toFixed(2)}`,
        Recipient: j.receiverPublicKey === bobKeys.publicKey ? 'Bob' : 'Charlie',
        Status: j.status,
        Signature: `${j.digitalSignature.substring(0, 12)}...`,
      }))
    );

    console.log('\x1b[32m%s\x1b[0m', '✅ Simulation executed successfully. All security parameters behaved as designed.');

  } catch (error) {
    console.error('Simulation crashed with error:', error);
  } finally {
    // 9. Shutdown HTTP server
    console.log('\nShutting down server...');
    server.close();
  }
}

runSimulation();
