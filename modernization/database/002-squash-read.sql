\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
    IF current_database() <> 'crossworld_workshop' OR session_user <> 'workshop_admin' THEN
        RAISE EXCEPTION 'The Squash proof requires its disposable database and administrator';
    END IF;
END
$$;

CREATE TABLE workshop.subject (
    issuer text NOT NULL,
    id text NOT NULL CHECK (id ~ '^[a-f0-9]{24}$'),
    name text NOT NULL,
    admitted boolean NOT NULL,
    PRIMARY KEY (issuer, id)
);

CREATE TABLE workshop.session (
    id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{64}$'),
    issuer text NOT NULL,
    subject_id text NOT NULL,
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (issuer, subject_id) REFERENCES workshop.subject
);

CREATE TABLE workshop.project (
    id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{24}$'),
    slug text NOT NULL UNIQUE,
    updated_at timestamptz NOT NULL,
    archived_at timestamptz,
    revision integer NOT NULL CHECK (revision >= 0),
    access_revision integer NOT NULL CHECK (access_revision >= 0)
);

CREATE TABLE workshop.membership (
    project_id text NOT NULL REFERENCES workshop.project ON DELETE CASCADE,
    issuer text NOT NULL,
    subject_id text NOT NULL,
    role text NOT NULL CHECK (role IN ('owner', 'worker', 'qa', 'viewer')),
    PRIMARY KEY (project_id, issuer, subject_id),
    FOREIGN KEY (issuer, subject_id) REFERENCES workshop.subject
);
CREATE UNIQUE INDEX membership_owner ON workshop.membership (project_id) WHERE role = 'owner';

CREATE TABLE workshop.work_item (
    project_id text NOT NULL REFERENCES workshop.project ON DELETE CASCADE,
    id uuid NOT NULL,
    number integer NOT NULL CHECK (number > 0),
    title text NOT NULL,
    type text NOT NULL,
    status text NOT NULL,
    parent_id uuid,
    testing_task_id uuid,
    archived_at timestamptz,
    removed_at timestamptz,
    comment_count integer NOT NULL DEFAULT 0 CHECK (comment_count >= 0),
    activity_count integer NOT NULL DEFAULT 0 CHECK (activity_count >= 0),
    fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, number),
    FOREIGN KEY (project_id, parent_id) REFERENCES workshop.work_item,
    FOREIGN KEY (project_id, testing_task_id) REFERENCES workshop.work_item
);

CREATE TABLE workshop.work_edge (
    project_id text NOT NULL,
    item_id uuid NOT NULL,
    target_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('prerequisite', 'revalidation')),
    position integer NOT NULL CHECK (position >= 0),
    PRIMARY KEY (project_id, item_id, kind, position),
    UNIQUE (project_id, item_id, kind, target_id),
    FOREIGN KEY (project_id, item_id) REFERENCES workshop.work_item ON DELETE CASCADE,
    FOREIGN KEY (project_id, target_id) REFERENCES workshop.work_item
);

GRANT SELECT ON workshop.subject, workshop.session, workshop.project,
    workshop.membership, workshop.work_item, workshop.work_edge TO workshop_reader;

COMMIT;
