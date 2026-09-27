CREATE TABLE users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX users_email_lower_uidx ON users (lower(email));

CREATE TYPE record_type AS ENUM ('income', 'expense');

CREATE TABLE categories (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id BIGINT REFERENCES categories(id) ON DELETE RESTRICT,
    record_type record_type NOT NULL,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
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
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id BIGINT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    record_type record_type NOT NULL,
    occurred_on DATE NOT NULL,
    amount_minor BIGINT NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 99999999999999),
    description TEXT CHECK (description IS NULL OR char_length(description) <= 128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT records_category_owner_type_fkey
        FOREIGN KEY (category_id, user_id, record_type)
        REFERENCES categories (id, user_id, record_type)
        ON DELETE RESTRICT
);

CREATE INDEX records_user_type_occurred_idx ON records (user_id, record_type, occurred_on DESC, id DESC);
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
