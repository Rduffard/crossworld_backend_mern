\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
    IF current_database() <> 'crossworld_workshop' OR session_user <> 'workshop_admin' THEN
        RAISE EXCEPTION 'The Workshop migration requires its disposable database and administrator';
    END IF;
END
$$;

CREATE ROLE workshop_reader LOGIN PASSWORD 'workshop-reader-synthetic';
REVOKE ALL ON DATABASE crossworld_workshop FROM PUBLIC;
GRANT CONNECT ON DATABASE crossworld_workshop TO workshop_reader;
REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA workshop;
CREATE TABLE workshop.fixture (
    id integer PRIMARY KEY,
    title text NOT NULL
);

GRANT USAGE ON SCHEMA workshop TO workshop_reader;
GRANT SELECT ON workshop.fixture TO workshop_reader;

COMMIT;
