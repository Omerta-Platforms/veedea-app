-- VEEDEA 0006: "Gate Staff" role (scans tickets at the door, sees nothing else).
-- Run this file ON ITS OWN, then run 0007. (PostgreSQL cannot use a new role value in the same transaction.)
alter type public.app_role add value if not exists 'gate_staff';
