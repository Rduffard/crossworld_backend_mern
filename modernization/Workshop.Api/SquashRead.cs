using System.Data;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;

namespace Workshop.Api;

internal static class SquashRead
{
    internal const string Issuer = "crossworld-session";
    // The Workshop only accepts synthetic sessions and runs on disposable data.
    private const string SigningKey = "workshop-only-synthetic-squash-signing-key";

    internal static void ConfigureAuthentication(IServiceCollection services)
    {
        services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer(options =>
        {
            options.MapInboundClaims = false;
            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidIssuer = Issuer,
                ValidAudience = "api",
                AudienceValidator = (audiences, _, _) => audiences?.SequenceEqual(["api"]) == true,
                ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
                IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(SigningKey)),
                ValidateIssuerSigningKey = true,
                ClockSkew = TimeSpan.Zero
            };
        });
    }

    internal static void Map(WebApplication app)
    {
        var work = app.MapGroup("/squash/projects/{projectId}/work");
        work.MapGet("", (string projectId, HttpContext context, WorkshopDatabase db, CancellationToken cancellationToken) =>
            ReadWork(projectId, null, null, context, db, cancellationToken));
        work.MapMethods("/{itemId}", ["GET", "HEAD"], (string projectId, string itemId, HttpContext context, WorkshopDatabase db, CancellationToken cancellationToken) =>
            ReadWork(projectId, itemId, null, context, db, cancellationToken));
        work.MapMethods("/{itemId}/attachments/{attachmentId}", ["GET", "HEAD"], ReadWork);
    }

    private static async Task<IResult> ReadWork(string projectId, string? itemId, string? attachmentId, HttpContext context, WorkshopDatabase db,
        CancellationToken cancellationToken)
    {
        var request = context.Request;
        var response = context.Response;
        response.Headers.CacheControl = "no-store";
        response.Headers.Vary = "Authorization";
        var authentication = await context.AuthenticateAsync();
        var subject = authentication.Principal?.FindFirst("_id")?.Value;
        var session = authentication.Principal?.FindFirst("sid")?.Value;
        if (!authentication.Succeeded || !request.Headers.Authorization.ToString().StartsWith("Bearer ", StringComparison.Ordinal) ||
            !IsHex(subject, 24) || !IsHex(session, 64))
        {
            return Error(401, "Authorization required");
        }

        // The membership, revision and projected data must describe one read snapshot.
        await using var snapshot = await db.Database.BeginTransactionAsync(IsolationLevel.RepeatableRead, cancellationToken);
        var access = await db.Database.SqlQuery<WorkAccess>($"""
            SELECT person.admitted AS "Admitted", membership.role AS "Role",
                project.revision AS "Revision", project.access_revision AS "AccessRevision",
                project.updated_at AS "UpdatedAt"
            FROM workshop.session session
            JOIN workshop.subject person ON (person.issuer, person.id) = (session.issuer, session.subject_id)
            LEFT JOIN workshop.membership membership ON (membership.issuer, membership.subject_id) = (person.issuer, person.id)
                AND membership.project_id = {projectId.ToLowerInvariant()}
            LEFT JOIN workshop.project project ON project.id = membership.project_id
            WHERE session.id = {session} AND session.issuer = {Issuer} AND session.subject_id = {subject}
                AND session.expires_at > CURRENT_TIMESTAMP
            """).SingleOrDefaultAsync(cancellationToken);

        if (access is null) return Error(401, "Authorization required");
        if (!access.Admitted)
        {
            return Results.Json(new { code = "squash_admission_required", message = "This Crossworld account has not been admitted to Squash." }, statusCode: 403);
        }
        if (!IsHex(projectId.ToLowerInvariant(), 24))
        {
            return Error(400, projectId.All(Uri.IsHexDigit) ? "\"value\" must be 24 characters long" : "\"value\" must only contain hexadecimal characters");
        }
        if (access.Role is null) return Error(404, "Project not found");

        projectId = projectId.ToLowerInvariant();
        if (itemId is not null)
        {
            if (!TryWorkId(itemId, out var workId)) return Error(404, "Work item not found");
            return attachmentId is null
                ? await ReadDetail(projectId, workId, db, cancellationToken)
                : await ReadAttachment(projectId, workId, attachmentId, response, db, cancellationToken);
        }

        var etag = $"\"squash-work-v4-{subject}-{projectId}-{access.Revision}-{access.UpdatedAt!.Value.ToUnixTimeMilliseconds()}\"";
        response.Headers.ETag = etag;
        if (request.GetTypedHeaders().CacheControl?.NoCache != true &&
            request.GetTypedHeaders().IfNoneMatch.Any(tag => tag.Tag.Value == etag || tag.Tag.Value == "*"))
        {
            return Results.StatusCode(304);
        }

        var people = await db.Database.SqlQuery<Person>($"""
            SELECT person.id AS "Id", person.name AS "Name", membership.role <> 'viewer' AS "CanTakeAssignments"
            FROM workshop.membership membership
            JOIN workshop.subject person ON (person.issuer, person.id) = (membership.issuer, membership.subject_id)
            WHERE membership.project_id = {projectId}
            ORDER BY person.id
            """).ToArrayAsync(cancellationToken);
        var projection = new WorkProjection(await ReadItems(projectId, db, cancellationToken));
        return Results.Ok(new
        {
            items = projection.Items(), progress = projection.ProjectProgress(), actorId = subject,
            revision = access.Revision, accessRevision = access.AccessRevision, canAddMembers = access.Role == "owner",
            role = access.Role, people
        });
    }

    private static Task<WorkRow[]> ReadItems(string projectId, WorkshopDatabase db, CancellationToken cancellationToken) =>
        db.Database.SqlQuery<WorkRow>($"""
            SELECT item.id AS "Id", item.number AS "Number", item.title AS "Title", item.type AS "Type", item.status AS "Status",
                item.parent_id AS "ParentId", item.testing_task_id AS "TestingTaskId", item.archived_at AS "ArchivedAt",
                item.removed_at AS "RemovedAt", history.comments AS "CommentCount", history.activities AS "ActivityCount",
                item.fields::text AS "Fields", evidence.attachments AS "Attachments",
                ARRAY(SELECT target_id FROM workshop.work_edge WHERE (project_id, item_id, kind) = (item.project_id, item.id, 'prerequisite') ORDER BY position) AS "PrerequisiteIds",
                ARRAY(SELECT target_id FROM workshop.work_edge WHERE (project_id, item_id, kind) = (item.project_id, item.id, 'revalidation') ORDER BY position) AS "RevalidationIds"
            FROM workshop.work_item item
            CROSS JOIN LATERAL (
                SELECT count(*) FILTER (WHERE kind = 'comment')::int AS comments,
                    count(*) FILTER (WHERE kind = 'activity')::int AS activities
                FROM workshop.work_history WHERE (project_id, item_id) = (item.project_id, item.id)
            ) history
            CROSS JOIN LATERAL (
                SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'size', size,
                    'authorId', author_id, 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                    ORDER BY position), '[]'::jsonb)::text AS attachments
                FROM workshop.work_attachment WHERE (project_id, item_id) = (item.project_id, item.id)
            ) evidence
            WHERE item.project_id = {projectId}
            ORDER BY item.number
            """).ToArrayAsync(cancellationToken);

    private static async Task<IResult> ReadDetail(string projectId, Guid itemId, WorkshopDatabase db, CancellationToken cancellationToken)
    {
        var detail = new WorkProjection(await ReadItems(projectId, db, cancellationToken)).Item(itemId);
        if (detail is null) return Error(404, "Work item not found");

        var history = await db.Database.SqlQuery<HistoryRow>($"""
            SELECT kind AS "Kind", record::text AS "Record" FROM workshop.work_history
            WHERE (project_id, item_id) = ({projectId}, {itemId}) ORDER BY position
            """).ToArrayAsync(cancellationToken);
        detail["comments"] = new JsonArray(history.Where(row => row.Kind == "comment").Select(row => JsonNode.Parse(row.Record)).ToArray());
        detail["activity"] = new JsonArray(history.Where(row => row.Kind == "activity").Select(row => JsonNode.Parse(row.Record)).ToArray());
        var bytes = System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(detail);
        return Results.Bytes(bytes, "application/json; charset=utf-8", entityTag: WeakEntityTag(bytes));
    }

    private static async Task<IResult> ReadAttachment(string projectId, Guid itemId, string attachmentId,
        HttpResponse response, WorkshopDatabase db, CancellationToken cancellationToken)
    {
        var canonicalId = TryWorkId(attachmentId, out _) ? attachmentId : null;
        // The item supplies the 404 distinction. The two joins scope metadata and bytes to this item and project.
        var file = await db.Database.SqlQuery<AttachmentRow>($"""
            SELECT attachment.name AS "Name", blob.content AS "Content"
            FROM workshop.work_item item
            LEFT JOIN workshop.work_attachment attachment ON (attachment.project_id, attachment.item_id) = (item.project_id, item.id)
                AND attachment.id = CAST({canonicalId} AS uuid)
            LEFT JOIN workshop.work_attachment_content blob ON (blob.project_id, blob.item_id, blob.attachment_id) =
                (attachment.project_id, attachment.item_id, attachment.id)
            WHERE (item.project_id, item.id) = ({projectId}, {itemId}) AND item.removed_at IS NULL
            """).SingleOrDefaultAsync(cancellationToken);
        if (file is null) return Error(404, "Work item not found");
        if (file.Content is null) return Error(404, "Attachment not found");

        response.Headers["X-Content-Type-Options"] = "nosniff";
        return Results.File(file.Content, "application/octet-stream", Path.GetFileName(file.Name),
            entityTag: WeakEntityTag(file.Content));
    }

    private static Microsoft.Net.Http.Headers.EntityTagHeaderValue WeakEntityTag(byte[] value)
    {
        // Express uses SHA-1 as a representation validator, independent of authentication.
        var digest = Convert.ToBase64String(System.Security.Cryptography.SHA1.HashData(value))[..27];
        return new($"\"{value.Length:x}-{digest}\"", isWeak: true);
    }

    private static bool TryWorkId(string value, out Guid id) => Guid.TryParseExact(value, "D", out id) && value == id.ToString("D");

    private static bool IsHex(string? value, int length) =>
        value is not null && value.Length == length && value.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static IResult Error(int code, string message) => Results.Json(new { message }, statusCode: code);

    private sealed record WorkAccess(bool Admitted, string? Role, int? Revision, int? AccessRevision, DateTimeOffset? UpdatedAt);
    private sealed record Person(string Id, string Name, bool CanTakeAssignments);
    private sealed record HistoryRow(string Kind, string Record);
    private sealed record AttachmentRow(string? Name, byte[]? Content);
}

internal sealed record WorkRow(Guid Id, int Number, string Title, string Type, string Status, Guid? ParentId,
    Guid? TestingTaskId, DateTimeOffset? ArchivedAt, DateTimeOffset? RemovedAt, int CommentCount, int ActivityCount,
    string Fields, string Attachments, Guid[] PrerequisiteIds, Guid[] RevalidationIds)
{
    internal bool Active => ArchivedAt is null && RemovedAt is null;
    internal bool Planning => Type is "milestone" or "release" or "objective";
}
