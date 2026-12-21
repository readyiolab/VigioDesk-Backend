-- One-time expiring BYOC setup links so non-technical owners can delegate
-- bucket configuration to their IT/DevOps team without sharing passwords.
CREATE TABLE IF NOT EXISTS tbl_org_storage_setup_token (
  id VARCHAR(255) PRIMARY KEY,
  organizationId VARCHAR(255) NOT NULL,
  tokenHash CHAR(64) NOT NULL,
  email VARCHAR(255) NULL,
  note VARCHAR(500) NULL,
  createdBy VARCHAR(255) NULL,
  expiresAt DATETIME(3) NOT NULL,
  usedAt DATETIME(3) NULL,
  revokedAt DATETIME(3) NULL,
  createdAt DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_org_setup_token_hash (tokenHash),
  INDEX idx_org_setup_token_org (organizationId, createdAt),
  FOREIGN KEY (organizationId) REFERENCES tbl_organization(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
