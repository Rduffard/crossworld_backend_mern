using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;

namespace Workshop.Api;

internal static class SquashPublic
{
    internal static void Map(WebApplication app)
    {
        var projects = app.MapGroup("/squash/projects").AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            context.HttpContext.Response.Headers.Vary = "Authorization";
            return await next(context);
        });
        projects.MapGet("/demos", Browse);
        projects.MapGet("/{projectId}/public", Read);
    }

    private static async Task<IResult> Browse(WorkshopDatabase db, CancellationToken cancellationToken)
    {
        var demos = await db.Database.SqlQuery<Summary>($"""
            SELECT demo.project_id AS "Id", demo.name AS "Name", demo.summary AS "SummaryText"
            FROM workshop.public_project demo JOIN workshop.project project ON project.id = demo.project_id
            WHERE project.archived_at IS NULL AND EXISTS (
                SELECT 1 FROM workshop.public_item WHERE project_id = demo.project_id)
            ORDER BY demo.name COLLATE "C", demo.project_id
            LIMIT 20
            """).ToArrayAsync(cancellationToken);
        return Results.Ok(demos.Select(demo => new { demo.Id, demo.Name, summary = demo.SummaryText }));
    }

    private static async Task<IResult> Read(string projectId, WorkshopDatabase db, CancellationToken cancellationToken)
    {
        var hex = projectId.All(Uri.IsHexDigit);
        if (!hex || projectId.Length != 24)
        {
            return Results.BadRequest(new
            {
                message = "Validation failed",
                details = new[] { new {
                    message = hex ? "\"projectId\" must be 24 characters long" : "\"projectId\" must only contain hexadecimal characters",
                    path = new[] { "projectId" }, type = hex ? "string.length" : "string.hex"
                } }
            });
        }
        var rows = await db.Database.SqlQuery<SnapshotRow>($"""
            SELECT demo.project_id AS "Id", demo.name AS "Name", demo.summary AS "SummaryText",
                item.number AS "Number", item.title AS "Title", item.type AS "Type", item.status AS "Status",
                item.priority AS "Priority", item.parent_number AS "ParentNumber", item.discipline AS "Discipline"
            FROM workshop.public_project demo JOIN workshop.project project ON project.id = demo.project_id
            LEFT JOIN workshop.public_item item ON item.project_id = demo.project_id
            WHERE demo.project_id = {projectId.ToLowerInvariant()} AND project.archived_at IS NULL
            ORDER BY item.position
            """).ToArrayAsync(cancellationToken);
        if (rows.Length == 0) return Results.NotFound(new { message = "Project not found" });

        var project = rows[0];
        if (project.Number is null) return Results.Ok(new { project.Id, project.Name, summary = project.SummaryText });

        var demo = rows.Select(row => new PublicItem(row.Number!.Value, row.Title!, row.Type!, row.Status!, row.Priority!,
            row.ParentNumber, row.Discipline));
        return Results.Ok(new { project.Id, project.Name, summary = project.SummaryText, demo });
    }

    private sealed record Summary(string Id, string Name, string SummaryText);
    private sealed record SnapshotRow(string Id, string Name, string SummaryText, int? Number, string? Title, string? Type,
        string? Status, string? Priority, int? ParentNumber, string? Discipline);
    private sealed record PublicItem(int Number, string Title, string Type, string Status, string Priority, int? ParentNumber,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Discipline);
}
