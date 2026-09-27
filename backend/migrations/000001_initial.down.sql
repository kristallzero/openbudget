DROP TABLE sessions;
DROP TABLE records;
DROP TRIGGER categories_record_type_immutable ON categories;
DROP FUNCTION prevent_category_record_type_change();
DROP TABLE categories;
DROP TYPE record_type;
DROP TABLE users;
