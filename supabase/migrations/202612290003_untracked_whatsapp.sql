-- WhatsApp copy/share and message text are browser-only, transient actions.
-- Remove any storage introduced by the earlier draft/share-history change.
drop table if exists public.daily_message_share_log;
drop table if exists public.daily_message_edits;
drop table if exists public.daily_submissions;
