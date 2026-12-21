ALTER TABLE `savedWorks` ADD `frameSyncedAt` integer;
--> statement-breakpoint
-- Older builds could advance their journal checkpoint without storing the frame.
DELETE FROM settings WHERE key IN (
  SELECT 'journalSync:' || owner FROM savedWorks WHERE owner GLOB 'account:*'
);
