using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Workshop.Api;

var builder = WebApplication.CreateBuilder(args);
var connection = WorkshopDatabase.ConnectionString(builder.Environment, builder.Configuration);
builder.Services.AddDbContext<WorkshopDatabase>(options => options.UseNpgsql(connection));
builder.Services.AddProblemDetails();
builder.Services.AddOpenApi();
SquashRead.ConfigureAuthentication(builder.Services);

var app = builder.Build();
app.UseExceptionHandler();
var revisionFile = Path.Combine(AppContext.BaseDirectory, "release-revision.txt");
if (File.Exists(revisionFile))
{
    var revision = File.ReadAllText(revisionFile).Trim();
    if (revision.Length != 40 || !revision.All(Uri.IsHexDigit))
    {
        throw new InvalidOperationException("The staged Workshop artifact requires a Git commit SHA.");
    }

    app.Use(async (context, next) =>
    {
        context.Response.Headers["X-Crossworld-Revision"] = revision;
        context.Response.Headers.CacheControl = "no-store";
        await next(context);
    });
}

app.UseStaticFiles();
if (app.Environment.IsDevelopment() || app.Environment.IsStaging())
{
    app.MapOpenApi();
    app.UseSwaggerUI(options => options.SwaggerEndpoint("/openapi/v1.json", "Crossworld Workshop v1"));
}

app.MapGet("/readyz", async (WorkshopDatabase db, CancellationToken cancellationToken) =>
{
    try
    {
        var initialized = await db.Fixtures.AnyAsync(fixture => fixture.Id == 1, cancellationToken);
        return initialized ? Results.Ok() : Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
    }
    // EF Core can wrap an Npgsql connection failure in InvalidOperationException.
    catch (Exception error) when (error is NpgsqlException or InvalidOperationException { InnerException: NpgsqlException })
    {
        return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
    }
}).Produces(StatusCodes.Status200OK).Produces(StatusCodes.Status503ServiceUnavailable);

app.MapGet("/workshop/fixture", async Task<Results<Ok<FixtureResponse>, NotFound>>
    (WorkshopDatabase db, CancellationToken cancellationToken) =>
{
    var fixture = await db.Fixtures.AsNoTracking()
        .Where(row => row.Id == 1)
        .Select(row => new FixtureResponse(row.Id, row.Title))
        .SingleOrDefaultAsync(cancellationToken);
    return fixture is null ? TypedResults.NotFound() : TypedResults.Ok(fixture);
});

SquashRead.Map(app);
SquashPublic.Map(app);

app.Run();

record FixtureResponse(int Id, string Title);
