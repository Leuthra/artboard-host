-- Decks can carry speaker notes. They are only shown to viewers when the admin turns this on.
ALTER TABLE projects ADD COLUMN show_notes INTEGER NOT NULL DEFAULT 0;
