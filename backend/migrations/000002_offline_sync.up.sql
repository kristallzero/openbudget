BEGIN;

LOCK TABLE users, categories, records, record_conversion_snapshots IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE record_conversion_snapshots
    DROP CONSTRAINT record_conversion_snapshots_source_check,
    ALTER COLUMN rate DROP NOT NULL,
    ALTER COLUMN effective_date DROP NOT NULL,
    ADD COLUMN status TEXT NOT NULL DEFAULT '',
    ADD CONSTRAINT record_conversion_snapshots_source_status CHECK (
        (status = '' AND source IN ('identity','frankfurter','manual','imported')
            AND rate IS NOT NULL AND effective_date IS NOT NULL)
        OR (status = 'provisional' AND source = 'cached' AND source_currency <> target_currency
            AND rate IS NOT NULL AND effective_date IS NOT NULL)
        OR (status = 'missing' AND source = 'unavailable' AND source_currency <> target_currency
            AND rate IS NULL AND effective_date IS NULL AND converted_minor = 0)
    );

CREATE TABLE desktop_sync_head (
    user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    revision BIGINT NOT NULL DEFAULT 0
);

-- One marker per resource keeps polling bounded by the amount of current
-- data and deleted IDs, irrespective of how often a resource is edited.
CREATE TABLE desktop_sync_change (
    user_id BIGINT NOT NULL REFERENCES desktop_sync_head(user_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('records', 'categories')),
    resource_id BIGINT NOT NULL,
    revision BIGINT NOT NULL,
    PRIMARY KEY (user_id, kind, resource_id),
    UNIQUE (user_id, revision)
);

INSERT INTO desktop_sync_head(user_id) SELECT id FROM users;

CREATE FUNCTION desktop_sync_add_account() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO desktop_sync_head(user_id) VALUES (NEW.id);
    RETURN NULL;
END;
$$;

CREATE FUNCTION desktop_sync_track_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    owner_id BIGINT;
    entity_id BIGINT;
    entity_kind TEXT;
    next_revision BIGINT;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD IS NOT DISTINCT FROM NEW THEN
        RETURN NULL;
    END IF;

    IF TG_TABLE_NAME = 'users' THEN
        owner_id := NEW.id;
    ELSIF TG_TABLE_NAME = 'record_conversion_snapshots' THEN
        entity_kind := 'records';
        entity_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.record_id ELSE NEW.record_id END;
        SELECT user_id INTO owner_id FROM records WHERE id = entity_id;
    ELSE
        entity_kind := TG_TABLE_NAME;
        owner_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
        entity_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    END IF;

    -- Deferred triggers take this per-account lock after domain writes. Its
    -- revision is visible only once the data and marker commit together.
    UPDATE desktop_sync_head SET revision = revision + 1 WHERE user_id = owner_id
        RETURNING revision INTO next_revision;
    IF next_revision IS NOT NULL AND entity_kind IS NOT NULL THEN
        INSERT INTO desktop_sync_change(user_id, kind, resource_id, revision)
        VALUES (owner_id, entity_kind, entity_id, next_revision)
        ON CONFLICT (user_id, kind, resource_id)
        DO UPDATE SET revision = EXCLUDED.revision;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER desktop_sync_new_account
    AFTER INSERT ON users
    FOR EACH ROW EXECUTE FUNCTION desktop_sync_add_account();

CREATE CONSTRAINT TRIGGER desktop_sync_account_change
    AFTER UPDATE ON users
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.version IS DISTINCT FROM NEW.version
        OR OLD.category_order_revision IS DISTINCT FROM NEW.category_order_revision
        OR OLD.record_order_revision IS DISTINCT FROM NEW.record_order_revision)
    EXECUTE FUNCTION desktop_sync_track_change();

CREATE CONSTRAINT TRIGGER desktop_sync_category_change
    AFTER INSERT OR UPDATE OR DELETE ON categories
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION desktop_sync_track_change();

CREATE CONSTRAINT TRIGGER desktop_sync_record_change
    AFTER INSERT OR UPDATE OR DELETE ON records
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION desktop_sync_track_change();

CREATE CONSTRAINT TRIGGER desktop_sync_conversion_change
    AFTER INSERT OR UPDATE OR DELETE ON record_conversion_snapshots
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION desktop_sync_track_change();

COMMIT;
