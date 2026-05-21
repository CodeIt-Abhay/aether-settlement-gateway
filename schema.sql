-- Database Schema for Aether Settlement Gateway

-- Enable UUID extension if needed
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Define journal entry statuses
CREATE TYPE journal_status AS ENUM ('SETTLED', 'COLLISION_REJECTED', 'REPLAY_REJECTED');

-- Users table storing accounts and balances
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    public_key TEXT UNIQUE NOT NULL,
    online_balance NUMERIC(20, 2) NOT NULL DEFAULT 0.00 CHECK (online_balance >= 0),
    escrow_offline_allowance NUMERIC(20, 2) NOT NULL DEFAULT 0.00 CHECK (escrow_offline_allowance >= 0),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Monotonic trackers table tracking the highest settled counter for each wallet
CREATE TABLE IF NOT EXISTS monotonic_trackers (
    public_key TEXT PRIMARY KEY REFERENCES users(public_key) ON DELETE CASCADE,
    last_settled_counter INT NOT NULL DEFAULT 0 CHECK (last_settled_counter >= 0),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Settled journal table auditing all transaction attempts
CREATE TABLE IF NOT EXISTS settled_journal (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    sender_public_key TEXT NOT NULL REFERENCES users(public_key),
    receiver_public_key TEXT NOT NULL REFERENCES users(public_key),
    amount NUMERIC(20, 2) NOT NULL CHECK (amount > 0),
    monotonic_counter INT NOT NULL CHECK (monotonic_counter >= 0),
    digital_signature TEXT UNIQUE NOT NULL,
    status journal_status NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    
    -- Crucial composite unique constraint: guarantees a sender + counter pair can only be logged once.
    -- Prevents double-spend replays or counter rollbacks from slipping past the worker lock checks.
    CONSTRAINT unique_sender_counter UNIQUE (sender_public_key, monotonic_counter)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_users_public_key ON users(public_key);
CREATE INDEX IF NOT EXISTS idx_journal_sender_counter ON settled_journal(sender_public_key, monotonic_counter);
