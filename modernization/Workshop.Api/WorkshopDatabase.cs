using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Workshop.Api;

internal sealed class WorkshopDatabase(DbContextOptions<WorkshopDatabase> options) : DbContext(options)
{
    public DbSet<WorkshopFixture> Fixtures => Set<WorkshopFixture>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        var fixture = modelBuilder.Entity<WorkshopFixture>();
        fixture.ToTable("fixture", "workshop");
        fixture.HasKey(row => row.Id);
        fixture.Property(row => row.Id).HasColumnName("id");
        fixture.Property(row => row.Title).HasColumnName("title");
    }

    internal static string ConnectionString(IHostEnvironment environment, IConfiguration configuration)
    {
        if (!environment.IsDevelopment() && !environment.IsStaging())
        {
            throw new InvalidOperationException("Workshop only runs in Development or Staging.");
        }

        var hosted = configuration.GetConnectionString("Workshop");
        if (configuration["Workshop:DatabaseMode"] == "hosted")
        {
            var target = new NpgsqlConnectionStringBuilder(hosted ?? "");
            if (string.IsNullOrEmpty(target.Host) ||
                !target.Host.EndsWith(".neon.tech", StringComparison.OrdinalIgnoreCase) ||
                target.Host.Contains(',') ||
                target.Database != "crossworld_workshop" ||
                target.Username != "workshop_reader" ||
                string.IsNullOrEmpty(target.Password) ||
                target.SslMode != SslMode.VerifyFull)
            {
                throw new InvalidOperationException("Hosted Workshop requires the dedicated sandbox reader and verified TLS.");
            }

            return target.ConnectionString;
        }

        if (hosted is not null)
        {
            throw new InvalidOperationException("Workshop does not accept a connection string override.");
        }

        var (host, port) = configuration["Workshop:DatabaseMode"] switch
        {
            null or "loopback" => ("127.0.0.1", 55432),
            "compose" => ("workshop-db", 5432),
            _ => throw new InvalidOperationException("Workshop database mode must be loopback or compose.")
        };

        return new NpgsqlConnectionStringBuilder
        {
            Host = host,
            Port = port,
            Database = "crossworld_workshop",
            Username = "workshop_reader",
            Password = "workshop-reader-synthetic",
            SslMode = SslMode.Disable,
            Timeout = 3,
            CommandTimeout = 3
        }.ConnectionString;
    }
}

internal sealed class WorkshopFixture
{
    public int Id { get; init; }
    public required string Title { get; init; }
}
