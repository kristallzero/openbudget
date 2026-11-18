CREATE TABLE users (
    id BIGINT GENERATED ALWAYS AS IDENTITY (MAXVALUE 9007199254740991) PRIMARY KEY,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    theme TEXT NOT NULL DEFAULT 'system',
    language TEXT NOT NULL DEFAULT 'en',
    date_format TEXT NOT NULL DEFAULT 'DD.MM.YYYY',
    timezone TEXT NOT NULL DEFAULT 'UTC',
    main_currency TEXT NOT NULL DEFAULT 'USD',
    record_sort TEXT NOT NULL DEFAULT 'occurred_on',
    record_sort_direction TEXT NOT NULL DEFAULT 'desc',
    category_sort TEXT NOT NULL DEFAULT 'manual',
    category_sort_direction TEXT NOT NULL DEFAULT 'asc',
    version BIGINT NOT NULL DEFAULT 1,
    category_order_revision BIGINT NOT NULL DEFAULT 1,
    record_order_revision BIGINT NOT NULL DEFAULT 1,
    history_revision BIGINT NOT NULL DEFAULT 1,
    reporting_revision BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT users_json_safe_id CHECK (id BETWEEN 1 AND 9007199254740991)
);

CREATE UNIQUE INDEX users_email_lower_uidx ON users (lower(email));

CREATE TYPE record_type AS ENUM ('income', 'expense');

CREATE TABLE categories (
    id BIGINT GENERATED ALWAYS AS IDENTITY (MAXVALUE 9007199254740991) PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id BIGINT REFERENCES categories(id) ON DELETE RESTRICT,
    record_type record_type NOT NULL,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 128),
    position BIGINT NOT NULL DEFAULT 0,
    version BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT categories_json_safe_id CHECK (id BETWEEN 1 AND 9007199254740991),
    CONSTRAINT categories_id_user_type_key UNIQUE (id, user_id, record_type),
    CONSTRAINT categories_parent_owner_type_fkey
        FOREIGN KEY (parent_id, user_id, record_type)
        REFERENCES categories (id, user_id, record_type)
        ON DELETE RESTRICT
);

CREATE UNIQUE INDEX categories_user_type_name_lower_uidx ON categories (user_id, record_type, lower(name));
CREATE INDEX categories_user_type_name_idx ON categories (user_id, record_type, name);
CREATE INDEX categories_parent_idx ON categories (parent_id);

CREATE FUNCTION prevent_category_record_type_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.record_type IS DISTINCT FROM OLD.record_type THEN
        RAISE EXCEPTION 'category record_type is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER categories_record_type_immutable
BEFORE UPDATE OF record_type ON categories
FOR EACH ROW EXECUTE FUNCTION prevent_category_record_type_change();

CREATE TABLE records (
    id BIGINT GENERATED ALWAYS AS IDENTITY (MAXVALUE 9007199254740991) PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id BIGINT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    record_type record_type NOT NULL,
    occurred_on DATE NOT NULL,
    amount_minor NUMERIC(38,0) NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    position BIGINT NOT NULL DEFAULT 0,
    version BIGINT NOT NULL DEFAULT 1,
    description TEXT CHECK (description IS NULL OR char_length(description) <= 128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT records_json_safe_id CHECK (id BETWEEN 1 AND 9007199254740991),
    CONSTRAINT records_category_owner_type_fkey
        FOREIGN KEY (category_id, user_id, record_type)
        REFERENCES categories (id, user_id, record_type)
        ON DELETE RESTRICT
);

CREATE TABLE record_conversion_snapshots (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    source_currency TEXT NOT NULL,
    source_amount_minor NUMERIC(38,0) NOT NULL CHECK (source_amount_minor > 0),
    source_precision SMALLINT NOT NULL CHECK (source_precision BETWEEN 0 AND 3),
    target_currency TEXT NOT NULL,
    rate NUMERIC(56,18) NOT NULL CHECK (rate > 0),
    requested_date DATE NOT NULL,
    effective_date DATE NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('identity','frankfurter','manual','imported')),
    provenance JSONB,
    converted_minor NUMERIC(38,0) NOT NULL CHECK (converted_minor >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX record_conversion_snapshots_record_idx ON record_conversion_snapshots(record_id,id DESC);

CREATE INDEX records_user_type_occurred_idx ON records (user_id, record_type, occurred_on DESC, id DESC);
CREATE INDEX records_user_day_order_idx ON records (user_id, occurred_on, position DESC, id);
CREATE INDEX records_user_category_idx ON records (user_id, category_id, occurred_on DESC);

CREATE TABLE sessions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token_hash BYTEA NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
);

CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE idempotency_results (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    fingerprint BYTEA NOT NULL,
    response JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);

CREATE TABLE installation_metadata (
    singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
    source_id UUID NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO installation_metadata(singleton) VALUES(true);

CREATE TABLE currency_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_currency TEXT NOT NULL,
    history_revision BIGINT NOT NULL,
    reporting_revision BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing','applied','cancelled')),
    version BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX currency_jobs_user_idx ON currency_jobs(user_id,id);
CREATE TABLE currency_job_rows (
    job_id UUID NOT NULL REFERENCES currency_jobs(id) ON DELETE CASCADE,
    record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    source_snapshot_id BIGINT NOT NULL REFERENCES record_conversion_snapshots(id) ON DELETE CASCADE,
    proposal JSONB,
    manual_approval_required BOOLEAN NOT NULL,
    approved BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY(job_id,record_id)
);

CREATE TABLE import_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','committed','cancelled')),
    version BIGINT NOT NULL DEFAULT 1,
    source_format TEXT NOT NULL CHECK (source_format IN ('csv','tsv','xlsx')),
    history_revision BIGINT NOT NULL,
    category_revision BIGINT NOT NULL,
    reporting_revision BIGINT NOT NULL,
    source_table JSONB NOT NULL,
    configuration JSONB,
    result JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX import_jobs_user_idx ON import_jobs(user_id,id);
CREATE TABLE record_provenance (
    record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    source_account TEXT NOT NULL,
    source_id TEXT NOT NULL,
    PRIMARY KEY(user_id,source,source_account,source_id)
);
CREATE INDEX record_provenance_record_idx ON record_provenance(record_id);
