import { generateKeyPairSync, sign, verify } from 'crypto';

/**
 * Generates an Ed25519 cryptographic key pair in standard PEM format.
 * Ed25519 is an elliptic curve signature scheme that provides 128-bit security
 * with very small signatures (64 bytes) and fast operations.
 */
export function generateKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: {
      type: 'spki',
      format: 'pem',
    },
    privateKeyEncoding: {
      type: 'pkcs8',
      format: 'pem',
    },
  });
  return { publicKey, privateKey };
}

/**
 * Deterministically serializes the transaction parameters into a standard JSON string.
 * This ensures the signature verification payload matches the signing payload byte-for-byte.
 */
export function serializeTransaction(
  senderPublicKey: string,
  receiverPublicKey: string,
  amount: number,
  monotonicCounter: number
): string {
  // Enforce a strict property sorting sequence for JSON serialization
  return JSON.stringify({
    amount: Number(amount.toFixed(2)),
    monotonicCounter,
    receiverPublicKey,
    senderPublicKey,
  });
}

/**
 * Simulates an offline device signing a transaction.
 * Signs the serialized transaction payload using the sender's private key.
 * 
 * @param privateKey Private key of the sender (PEM format)
 * @param payload Transaction contents (sender, receiver, amount)
 * @param monotonicCounter Monotonic counter value representing sequence
 * @returns Cryptographically signed signature as a hex-encoded string
 */
export function signTransaction(
  privateKey: string,
  payload: { senderPublicKey: string; receiverPublicKey: string; amount: number },
  monotonicCounter: number
): string {
  const serialized = serializeTransaction(
    payload.senderPublicKey,
    payload.receiverPublicKey,
    payload.amount,
    monotonicCounter
  );
  
  const buffer = Buffer.from(serialized, 'utf-8');
  // Sign using Ed25519
  const signature = sign(null, buffer, privateKey);
  return signature.toString('hex');
}

/**
 * Validates a signature against the sender's public key and the transaction payload.
 * 
 * @param publicKey Public key of the sender (PEM format)
 * @param payload Transaction contents
 * @param monotonicCounter Monotonic counter value
 * @param signature Hex-encoded signature to verify
 * @returns true if signature matches, false otherwise
 */
export function verifyTransaction(
  publicKey: string,
  payload: { senderPublicKey: string; receiverPublicKey: string; amount: number },
  monotonicCounter: number,
  signature: string
): boolean {
  try {
    const serialized = serializeTransaction(
      payload.senderPublicKey,
      payload.receiverPublicKey,
      payload.amount,
      monotonicCounter
    );
    
    const dataBuffer = Buffer.from(serialized, 'utf-8');
    const signatureBuffer = Buffer.from(signature, 'hex');
    
    return verify(null, dataBuffer, publicKey, signatureBuffer);
  } catch (error) {
    console.error('Cryptographic signature verification errored:', error);
    return false;
  }
}
