-- Phase 1-3 performance & reliability schema updates.
-- Safe to run once before deploy (boot DDL also ensures these idempotently).

-- Track when a job actually STARTED processing so reapStalledJobs never kills
-- jobs that sat waiting in queue during a traffic spike.
ALTER TABLE tbl_job
  ADD COLUMN startedAt DATETIME(3) NULL AFTER createdAt,
  ADD COLUMN updatedAt DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) AFTER completedAt;

CREATE INDEX idx_job_status_started ON tbl_job (status, startedAt);

-- Speed up post-chunk aggregate counts on large Letter Studio batches (500-5000 rows).
CREATE INDEX idx_letter_emp_batch_send_val ON tbl_letter_batch_employee (batchId, sendStatus, validationStatus);
