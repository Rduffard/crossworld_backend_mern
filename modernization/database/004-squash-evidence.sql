\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
    IF current_database() <> 'crossworld_workshop' OR session_user <> 'workshop_admin' THEN
        RAISE EXCEPTION 'The private Work proof requires its disposable database and administrator';
    END IF;
END
$$;

ALTER TABLE workshop.work_item DROP COLUMN comment_count, DROP COLUMN activity_count;

CREATE TABLE workshop.work_history (
    project_id text NOT NULL,
    item_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('comment', 'activity')),
    position integer NOT NULL CHECK (position >= 0),
    record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
    PRIMARY KEY (project_id, item_id, kind, position),
    FOREIGN KEY (project_id, item_id) REFERENCES workshop.work_item ON DELETE CASCADE
);

CREATE TABLE workshop.work_attachment (
    project_id text NOT NULL,
    item_id uuid NOT NULL,
    id uuid NOT NULL,
    position integer NOT NULL CHECK (position >= 0),
    name text NOT NULL,
    size integer NOT NULL CHECK (size BETWEEN 0 AND 5242880),
    author_id text NOT NULL CHECK (author_id ~ '^[a-f0-9]{24}$'),
    created_at timestamptz NOT NULL,
    PRIMARY KEY (project_id, item_id, id),
    UNIQUE (project_id, item_id, position),
    FOREIGN KEY (project_id, item_id) REFERENCES workshop.work_item ON DELETE CASCADE
);

CREATE TABLE workshop.work_attachment_content (
    project_id text NOT NULL,
    item_id uuid NOT NULL,
    attachment_id uuid NOT NULL,
    content bytea NOT NULL CHECK (octet_length(content) <= 5242880),
    PRIMARY KEY (project_id, item_id, attachment_id),
    FOREIGN KEY (project_id, item_id, attachment_id) REFERENCES workshop.work_attachment ON DELETE CASCADE
);

GRANT SELECT ON workshop.work_history, workshop.work_attachment, workshop.work_attachment_content TO workshop_reader;
COMMIT;
