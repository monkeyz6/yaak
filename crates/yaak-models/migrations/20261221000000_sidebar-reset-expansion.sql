-- Add a setting to forget descendant expansion state when a sidebar folder is collapsed
ALTER TABLE settings
    ADD COLUMN sidebar_reset_expansion_on_collapse BOOLEAN DEFAULT FALSE NOT NULL;
