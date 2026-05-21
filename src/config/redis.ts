import Redis from 'ioredis';
import * as dotenv from 'dotenv';

dotenv.config();

let redisClient: Redis | null = null;
let isRedisMock = false;

// In-Memory Fallback Set for atomic idempotency checks
const mockCache = new Set<string>();

export async function initializeRedis() {
  if (process.env.MOCK_INFRA === 'true') {
    isRedisMock = true;
    console.log('\x1b[33m%s\x1b[0m', '⚠️  MOCK_INFRA is set to true. Running with Aether In-Memory Cache.');
    return;
  }

  try {
    redisClient = new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: parseInt(process.env.REDIS_PORT || '6379'),
      connectTimeout: 2000,
      maxRetriesPerRequest: 1,
    });

    // Suppress background reconnect logs and unhandled error warnings
    redisClient.on('error', (err) => {
      // Quietly consume reconnection errors since fallback mockCache handles transactions
    });

    // Check connection
    await new Promise<void>((resolve, reject) => {
      redisClient!.ping((err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    console.log('\x1b[32m%s\x1b[0m', '✅ Successfully connected to Redis.');
  } catch (error: any) {
    isRedisMock = true;
    redisClient = null;
    console.log('\x1b[33m%s\x1b[0m', '⚠️  Redis connection failed. Falling back to Aether In-Memory Cache.');
    console.log(`Connection error details: ${error.message}`);
  }
}

/**
 * Atomically checks if the digital signature has already been processed and sets it.
 * Emulates Redis SETNX with a 24-hour expiration window.
 * 
 * @param signature Transaction signature to evaluate
 * @returns true if signature is new and successfully set (not a replay), false if it already exists
 */
export async function checkAndSetSignature(signature: string): Promise<boolean> {
  if (isRedisMock || !redisClient) {
    if (mockCache.has(signature)) {
      return false; // Signature already processed (replay detected)
    }
    mockCache.add(signature);
    return true; // Signature unique, registered
  }

  try {
    // SET key value EX seconds NX -> NX: Only set the key if it does not already exist
    const result = await redisClient.set(`sig:${signature}`, '1', 'EX', 86400, 'NX');
    return result === 'OK';
  } catch (error) {
    console.error('Redis operation failed, falling back to local set:', error);
    // Graceful fallback to mockCache to prevent API disruption
    if (mockCache.has(signature)) return false;
    mockCache.add(signature);
    return true;
  }
}

/**
 * Clear cache helper for testing purposes
 */
export function clearSignatureCache() {
  mockCache.clear();
}
