\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
    IF current_database() <> 'crossworld_workshop' OR session_user <> 'workshop_admin' THEN
        RAISE EXCEPTION 'The Workshop reset requires its disposable database and administrator';
    END IF;
END
$$;

TRUNCATE workshop.fixture;
INSERT INTO workshop.fixture (id, title) VALUES (1, 'Synthetic Squash fixture');

COMMIT;
