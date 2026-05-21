// Shared Type Definitions for Aether Gateway

export type JournalStatus = 'SETTLED' | 'COLLISION_REJECTED' | 'REPLAY_REJECTED';

export interface User {
  id: string;
  publicKey: string;
  onlineBalance: number;
  escrowOfflineAllowance: number;
  createdAt: Date;
}

export interface MonotonicTracker {
  publicKey: string;
  lastSettledCounter: number;
  updatedAt: Date;
}

export interface SettledJournal {
  id: string;
  senderPublicKey: string;
  receiverPublicKey: string;
  amount: number;
  monotonicCounter: number;
  digitalSignature: string;
  status: JournalStatus;
  createdAt: Date;
}

export interface TransactionPayload {
  senderPublicKey: string;
  receiverPublicKey: string;
  amount: number;
}

export interface SignedTransaction {
  senderPublicKey: string;
  receiverPublicKey: string;
  amount: number;
  monotonicCounter: number;
  digitalSignature: string;
}

export interface ReconciliationBatchRequest {
  transactions: SignedTransaction[];
}

export interface IngestionResult {
  signature: string;
  status: JournalStatus | 'ACCEPTED';
  reason?: string;
}
