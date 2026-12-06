\set ON_ERROR_STOP on

DO $$
BEGIN
    IF current_database() <> 'crossworld_workshop' OR session_user <> 'workshop_reader' THEN
        RAISE EXCEPTION 'This test requires the disposable database and runtime reader';
    END IF;

    IF (SELECT title FROM workshop.fixture WHERE id = 1) IS DISTINCT FROM 'Synthetic Squash fixture' THEN
        RAISE EXCEPTION 'The Workshop reader could not find the expected fixture';
    END IF;

    BEGIN
        UPDATE workshop.fixture SET title = 'Unauthorized write' WHERE id = 1;
        RAISE EXCEPTION 'The Workshop reader was allowed to write';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;

    IF NOT EXISTS (SELECT 1 FROM workshop.work_attachment_content WHERE octet_length(content) > 0) THEN
        RAISE EXCEPTION 'The Workshop reader could not find the expected evidence fixture';
    END IF;

    BEGIN
        UPDATE workshop.work_attachment_content SET content = content WHERE false;
        RAISE EXCEPTION 'The Workshop reader had attachment update permission';
    EXCEPTION WHEN insufficient_privilege THEN
        NULL;
    END;
END
$$;
