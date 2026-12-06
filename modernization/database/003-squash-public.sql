\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
    IF current_database() <> 'crossworld_workshop' OR session_user <> 'workshop_admin' THEN
        RAISE EXCEPTION 'The Squash snapshot proof requires its disposable database and administrator';
    END IF;
END
$$;

CREATE TABLE workshop.public_project (
    project_id text PRIMARY KEY REFERENCES workshop.project ON DELETE CASCADE,
    name text NOT NULL,
    summary text NOT NULL
);

-- Published values come from an explicit snapshot. They can outlive edits to live Work.
CREATE TABLE workshop.public_item (
    project_id text NOT NULL REFERENCES workshop.public_project ON DELETE CASCADE,
    position integer NOT NULL CHECK (position BETWEEN 0 AND 29),
    number integer NOT NULL CHECK (number > 0),
    title text NOT NULL,
    type text NOT NULL,
    status text NOT NULL,
    priority text NOT NULL,
    parent_number integer,
    discipline text,
    CONSTRAINT public_item_discipline_check CHECK (discipline IS NULL OR (discipline = 'qa' AND type IN ('task', 'subtask'))),
    PRIMARY KEY (project_id, position),
    UNIQUE (project_id, number),
    FOREIGN KEY (project_id, parent_number) REFERENCES workshop.public_item (project_id, number)
);

GRANT SELECT ON workshop.public_project, workshop.public_item TO workshop_reader;
COMMIT;
