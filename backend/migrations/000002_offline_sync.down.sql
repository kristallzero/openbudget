BEGIN;

LOCK TABLE users, categories, records, record_conversion_snapshots IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM record_conversion_snapshots WHERE status <> '') THEN
        RAISE EXCEPTION 'Cannot roll back deferred conversion while provisional or missing conversion snapshots exist';
    END IF;
END;
$$;

DROP TRIGGER desktop_sync_conversion_change ON record_conversion_snapshots;
DROP TRIGGER desktop_sync_record_change ON records;
DROP TRIGGER desktop_sync_category_change ON categories;
DROP TRIGGER desktop_sync_account_change ON users;
DROP TRIGGER desktop_sync_new_account ON users;
DROP FUNCTION desktop_sync_track_change();
DROP FUNCTION desktop_sync_add_account();
DROP TABLE desktop_sync_change;
DROP TABLE desktop_sync_head;

ALTER TABLE record_conversion_snapshots
    DROP CONSTRAINT record_conversion_snapshots_source_status,
    ALTER COLUMN rate SET NOT NULL,
    ALTER COLUMN effective_date SET NOT NULL,
    DROP COLUMN status,
    ADD CONSTRAINT record_conversion_snapshots_source_check
        CHECK (source IN ('identity','frankfurter','manual','imported'));

COMMIT;
