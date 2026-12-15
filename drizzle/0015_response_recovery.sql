CREATE TABLE IF NOT EXISTS gateway_response_recovery (
  request_id TEXT PRIMARY KEY REFERENCES gateway_requests(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  iv BLOB,
  ciphertext BLOB,
  CHECK ((iv IS NULL) = (ciphertext IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_gateway_response_recovery_expires
  ON gateway_response_recovery(expires_at);
