using System.Data;
using System.Text;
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

    internal static void Map(WebApplication app) =>
        app.MapGet("/squash/projects/{projectId}/work", ReadWork);

    private static async Task<IResult> ReadWork(string projectId, HttpContext context, WorkshopDatabase db,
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
        var items = await db.Database.SqlQuery<WorkRow>($"""
            SELECT item.id AS "Id", item.number AS "Number", item.title AS "Title", item.type AS "Type", item.status AS "Status",
                item.parent_id AS "ParentId", item.testing_task_id AS "TestingTaskId", item.archived_at AS "ArchivedAt",
                item.removed_at AS "RemovedAt", item.comment_count AS "CommentCount", item.activity_count AS "ActivityCount",
                item.fields::text AS "Fields",
                ARRAY(SELECT target_id FROM workshop.work_edge WHERE (project_id, item_id, kind) = (item.project_id, item.id, 'prerequisite') ORDER BY position) AS "PrerequisiteIds",
                ARRAY(SELECT target_id FROM workshop.work_edge WHERE (project_id, item_id, kind) = (item.project_id, item.id, 'revalidation') ORDER BY position) AS "RevalidationIds"
            FROM workshop.work_item item WHERE item.project_id = {projectId}
            ORDER BY item.number
            """).ToArrayAsync(cancellationToken);
        var projection = new WorkProjection(items);
        return Results.Ok(new
        {
            items = projection.Items(), progress = projection.ProjectProgress(), actorId = subject,
            revision = access.Revision, accessRevision = access.AccessRevision, canAddMembers = access.Role == "owner",
            role = access.Role, people
        });
    }

    private static bool IsHex(string? value, int length) =>
        value is not null && value.Length == length && value.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static IResult Error(int code, string message) => Results.Json(new { message }, statusCode: code);

    private sealed record WorkAccess(bool Admitted, string? Role, int? Revision, int? AccessRevision, DateTimeOffset? UpdatedAt);
    private sealed record Person(string Id, string Name, bool CanTakeAssignments);
}

internal sealed record WorkRow(Guid Id, int Number, string Title, string Type, string Status, Guid? ParentId,
    Guid? TestingTaskId, DateTimeOffset? ArchivedAt, DateTimeOffset? RemovedAt, int CommentCount, int ActivityCount,
    string Fields, Guid[] PrerequisiteIds, Guid[] RevalidationIds)
{
    internal bool Active => ArchivedAt is null && RemovedAt is null;
    internal bool Planning => Type is "milestone" or "release" or "objective";
}
