\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
    IF current_database() <> 'crossworld_workshop' OR session_user <> 'workshop_admin' THEN
        RAISE EXCEPTION 'The Squash reset requires its disposable database and administrator';
    END IF;
END
$$;

TRUNCATE workshop.work_edge, workshop.work_item, workshop.membership,
    workshop.project, workshop.session, workshop.subject, workshop.public_project, workshop.public_item;

INSERT INTO workshop.subject (issuer, id, name, admitted)
SELECT 'crossworld-session', lpad(account::text, 24, '0'), name, admitted
FROM (VALUES (1, 'Owner', true), (2, 'Engineering', true), (3, 'QA', true),
             (4, 'Viewer', true), (5, 'Unadmitted', false), (6, 'Former member', true))
AS synthetic(account, name, admitted);

INSERT INTO workshop.session (id, issuer, subject_id, expires_at)
SELECT lpad(right(id, 1), 64, '0'), issuer, id, '2099-01-01T00:00:00Z'
FROM workshop.subject;

INSERT INTO workshop.project (id, slug, updated_at, archived_at, revision, access_revision)
VALUES ('100000000000000000000001', 'workshop-work-proof', '2026-12-05T12:00:00Z', NULL, 19, 7),
       ('100000000000000000000002', 'workshop-archived-proof', '2026-12-05T12:00:00Z', '2026-12-05T12:00:00Z', 3, 4);

INSERT INTO workshop.membership (project_id, issuer, subject_id, role)
SELECT '100000000000000000000001', 'crossworld-session', lpad(account::text, 24, '0'), role
FROM (VALUES (1, 'owner'), (2, 'worker'), (3, 'qa'), (4, 'viewer')) AS synthetic(account, role);
INSERT INTO workshop.membership VALUES ('100000000000000000000002', 'crossworld-session', lpad('1', 24, '0'), 'owner');

WITH synthetic(number, title, type, status, parent, testing, archived, removed, comments, activity, extra) AS (VALUES
    (1, 'Historical milestone', 'milestone', 'review', NULL, NULL, false, false, 0, 2, '{}'::jsonb),
    (2, 'Historical release', 'release', 'backlog', 1, NULL, false, false, 1, 3, '{}'::jsonb),
    (3, 'Implemented task', 'task', 'done', 2, NULL, false, false, 2, 4, '{"discipline":"engineering"}'::jsonb),
    (4, 'Dependent verification', 'task', 'ready', 2, NULL, false, false, 0, 2, '{"discipline":"qa"}'::jsonb),
    (5, 'Verification finding', 'bug', 'backlog', 4, 4, false, false, 0, 1, '{"severity":"minor"}'::jsonb),
    (6, 'Archived history', 'task', 'done', 2, NULL, true, false, 1, 2, '{}'::jsonb),
    (7, 'Removed draft', 'task', 'backlog', NULL, NULL, true, true, 0, 1, '{}'::jsonb),
    (8, 'Second implementation', 'task', 'ready', 2, NULL, false, false, 0, 1, '{}'::jsonb),
    (9, 'Historical done waiting on revalidation', 'task', 'done', 2, NULL, false, false, 0, 2, '{}'::jsonb)
)
INSERT INTO workshop.work_item
    (project_id, id, number, title, type, status, parent_id, testing_task_id, archived_at, removed_at, comment_count, activity_count, fields)
SELECT '100000000000000000000001', ('10000000-0000-4000-8000-' || lpad(number::text, 12, '0'))::uuid,
       number, title, type, status,
       ('10000000-0000-4000-8000-' || lpad(parent::text, 12, '0'))::uuid,
       ('10000000-0000-4000-8000-' || lpad(testing::text, 12, '0'))::uuid,
       CASE WHEN archived THEN '2026-12-05T12:00:00Z'::timestamptz END,
       CASE WHEN removed THEN '2026-12-05T12:00:00Z'::timestamptz END,
       comments, activity,
       '{"description":"","priority":"medium","assigneeId":null,"labels":[],"criteria":[],"estimate":null,"startDate":null,"dueDate":null,"version":2,"attachments":[],"createdAt":"2026-12-05T12:00:00.000Z","updatedAt":"2026-12-05T12:00:00.000Z"}'::jsonb || extra
FROM synthetic;

-- Reuse UUIDs under a second project so the parity fixture exercises qualified links.
INSERT INTO workshop.work_item (project_id, id, number, title, type, status, fields)
SELECT '100000000000000000000002', id, number, 'Archived project work ' || number,
       'task', 'ready', fields
FROM workshop.work_item
WHERE project_id = '100000000000000000000001' AND number IN (1, 2);

INSERT INTO workshop.work_edge (project_id, item_id, target_id, kind, position)
VALUES ('100000000000000000000001', '10000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000003', 'prerequisite', 0),
       ('100000000000000000000001', '10000000-0000-4000-8000-000000000009', '10000000-0000-4000-8000-000000000008', 'prerequisite', 0),
       ('100000000000000000000001', '10000000-0000-4000-8000-000000000009', '10000000-0000-4000-8000-000000000008', 'revalidation', 0),
       ('100000000000000000000002', '10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'prerequisite', 0);

INSERT INTO workshop.public_project (project_id, name, summary)
VALUES ('100000000000000000000001', 'Synthetic public project', 'Explicit demo fixture'),
       ('100000000000000000000002', 'Synthetic archived project', 'Archived demo fixture');
INSERT INTO workshop.public_item (project_id, position, number, title, type, status, priority, parent_number, discipline)
VALUES ('100000000000000000000001', 0, 2, 'Published release title', 'release', 'review', 'high', NULL, NULL),
       ('100000000000000000000001', 1, 4, 'Published verification title', 'task', 'ready', 'medium', 2, 'qa'),
       ('100000000000000000000002', 0, 1, 'Archived published title', 'task', 'ready', 'medium', NULL, NULL);

COMMIT;
