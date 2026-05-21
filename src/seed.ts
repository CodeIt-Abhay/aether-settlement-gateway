import * as fs from 'fs';
import * as path from 'path';
import { Pool } from 'pg';
import { generateKeyPair } from './services/crypto';
import * as dotenv from 'dotenv';

dotenv.config();

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432'),
  user: process.env.DB_USER || 'aether_user',
  password: process.env.DB_PASSWORD || 'aether_password',
  database: process.env.DB_NAME || 'aether',
});

async function runSeed() {
  console.log('\n======================================================');
  console.log('             AETHER DATABASE SEEDING ENGINE           ');
  console.log('======================================================\n');

  try {
    // 1. Load and execute schema.sql
    console.log('📖 Loading schema.sql...');
    const schemaPath = path.join(__dirname, '../schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf-8');

    console.log('⚡ Initializing database tables, enums, and indexes...');
    // We execute the raw SQL queries
    await pool.query(schemaSql);
    console.log('✅ Database schema initialized successfully.');

    // 2. Generate Credentials for Demo Entities
    console.log('\n🔑 Generating Ed25519 keys for Alice and Bob...');
    const alice = generateKeyPair();
    const bob = generateKeyPair();

    // 3. Clear existing data to ensure clean seed state
    console.log('🧹 Clearing existing table data...');
    await pool.query('TRUNCATE settled_journal, monotonic_trackers, users CASCADE');

    // 4. Insert Alice (Sender) with $1000.00
    console.log('👤 Registering Alice (Balance: $1000.00)...');
    await pool.query(
      'INSERT INTO users (public_key, online_balance) VALUES ($1, $2)',
      [alice.publicKey, 1000.00]
    );
    await pool.query(
      'INSERT INTO monotonic_trackers (public_key, last_settled_counter) VALUES ($1, 0)',
      [alice.publicKey]
    );

    // 5. Insert Bob (Receiver) with $200.00
    console.log('👤 Registering Bob (Balance: $200.00)...');
    await pool.query(
      'INSERT INTO users (public_key, online_balance) VALUES ($1, $2)',
      [bob.publicKey, 200.00]
    );
    await pool.query(
      'INSERT INTO monotonic_trackers (public_key, last_settled_counter) VALUES ($1, 0)',
      [bob.publicKey]
    );

    console.log('\n\x1b[32m%s\x1b[0m', '🎉 Real PostgreSQL database seeded successfully!');
    
    // Save generated keys to files in keys/ directory for manual testing
    const keysDir = path.join(__dirname, '../keys');
    if (!fs.existsSync(keysDir)) {
      fs.mkdirSync(keysDir);
    }
    
    fs.writeFileSync(path.join(keysDir, 'alice_public.pem'), alice.publicKey);
    fs.writeFileSync(path.join(keysDir, 'alice_private.pem'), alice.privateKey);
    fs.writeFileSync(path.join(keysDir, 'bob_public.pem'), bob.publicKey);
    fs.writeFileSync(path.join(keysDir, 'bob_private.pem'), bob.privateKey);

    console.log('\n🔑 Credentials saved to keys/ directory:');
    console.log(`  -> Alice keys: keys/alice_public.pem & keys/alice_private.pem`);
    console.log(`  -> Bob keys:   keys/bob_public.pem & keys/bob_private.pem`);
    console.log('\n💡 You can now start the Express API using:');
    console.log('   npm run dev\n');

  } catch (error) {
    console.error('❌ Seeding failed:', error);
  } finally {
    await pool.end();
  }
}

runSeed();
