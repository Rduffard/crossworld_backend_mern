using System.Text.Json.Nodes;

namespace Workshop.Api;

internal sealed class WorkProjection(WorkRow[] items)
{
    private readonly Dictionary<Guid, WorkRow> byId = items.ToDictionary(item => item.Id);
    private readonly ILookup<Guid?, WorkRow> children = items.Where(item => item.Active).ToLookup(item => item.ParentId);
    private readonly Dictionary<Guid, bool> completed = [];
    private readonly Dictionary<Guid, bool> actionable = [];
    private readonly HashSet<Guid> checkingCompletion = [];
    private readonly HashSet<Guid> checkingActionable = [];

    internal object ProjectProgress()
    {
        var (done, total) = Progress(Grouped(items.Where(item => item.ParentId is null)));
        return new { done, total };
    }

    internal JsonObject[] Items() => items.Where(item => item.RemovedAt is null).Select(Project).ToArray();

    internal JsonObject? Item(Guid id) => byId.TryGetValue(id, out var item) && item.RemovedAt is null ? Project(item) : null;

    private JsonObject Project(WorkRow item)
    {
        var waitingOn = Dependencies(item).Where(id => !Complete(byId.GetValueOrDefault(id))).ToArray();
        var complete = Complete(item);
        var progress = children.Contains(item.Id) ? Progress(Grouped(children[item.Id])) : Progress([item]);
        var fields = JsonNode.Parse(item.Fields)!.AsObject();
        fields["id"] = item.Id;
        fields["number"] = item.Number;
        fields["title"] = item.Title;
        fields["type"] = item.Type;
        fields["status"] = item.Status;
        fields["parentId"] = item.ParentId?.ToString();
        if (item.TestingTaskId is Guid testingTask) fields["testingTaskId"] = testingTask;
        if (item.ArchivedAt is DateTimeOffset archivedAt) fields["archivedAt"] = archivedAt.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'");
        fields["prerequisiteIds"] = IdArray(item.PrerequisiteIds);
        fields["progress"] = new JsonObject { ["done"] = progress.done, ["total"] = progress.total };
        fields["complete"] = complete;
        fields["waitingOn"] = IdArray(waitingOn);
        fields["revalidationIds"] = IdArray(item.Status == "done" ? item.RevalidationIds.Concat(waitingOn).Distinct() : item.RevalidationIds);
        fields["automaticCompletion"] = !OwnUnit(item);
        fields["readyToStart"] = item.Active && item.Status == "ready" && waitingOn.Length == 0 && !complete;
        fields["commentCount"] = item.CommentCount;
        fields["activityCount"] = item.ActivityCount;
        fields["attachments"] = JsonNode.Parse(item.Attachments);
        return fields;
    }

    private IEnumerable<WorkRow> Ancestry(WorkRow item)
    {
        var seen = new HashSet<Guid>();
        for (WorkRow? current = item; current is not null && seen.Add(current.Id);
             current = current.ParentId is Guid parent ? byId.GetValueOrDefault(parent) : null)
        {
            yield return current;
        }
    }

    private IEnumerable<Guid> Prerequisites(WorkRow item) => Ancestry(item).SelectMany(ancestor => ancestor.PrerequisiteIds).Distinct();

    private IEnumerable<Guid> Dependencies(WorkRow item) => item.Type == "bug"
        ? Prerequisites(item).Concat(children[item.Id].Select(child => child.Id)).Distinct()
        : Prerequisites(item);

    private bool OwnUnit(WorkRow item) => item.Active && (item.Type == "bug" || (!item.Planning && !children.Contains(item.Id)));

    private bool HasActionableWork(WorkRow item)
    {
        if (actionable.TryGetValue(item.Id, out var result)) return result;
        if (!checkingActionable.Add(item.Id)) return false;
        result = OwnUnit(item) || children[item.Id].Any(HasActionableWork);
        checkingActionable.Remove(item.Id);
        actionable[item.Id] = result;
        return result;
    }

    private bool Complete(WorkRow? item)
    {
        if (item is null || !item.Active) return false;
        if (completed.TryGetValue(item.Id, out var result)) return result;
        if (!checkingCompletion.Add(item.Id)) return false;

        var work = children[item.Id].Where(HasActionableWork).ToArray();
        var own = OwnUnit(item);
        result = item.RevalidationIds.Length == 0 && (work.Length > 0 || own) &&
            Prerequisites(item).All(id => Complete(byId.GetValueOrDefault(id))) && work.All(Complete) &&
            (!own || item.Status is "done" or "rejected");
        checkingCompletion.Remove(item.Id);
        completed[item.Id] = result;
        return result;
    }

    private IEnumerable<WorkRow> Grouped(IEnumerable<WorkRow> entries)
    {
        var visited = new HashSet<Guid>();
        var remaining = new Stack<WorkRow>(entries.Reverse());
        while (remaining.TryPop(out var item))
        {
            if (!visited.Add(item.Id)) continue;
            if (!item.Planning)
            {
                if (HasActionableWork(item)) yield return item;
                continue;
            }
            foreach (var child in children[item.Id].Reverse()) remaining.Push(child);
        }
    }

    private (int done, int total) Progress(IEnumerable<WorkRow> entries)
    {
        var work = entries.Where(HasActionableWork).ToArray();
        return (work.Count(item => Complete(item) && Ancestry(item).All(ancestor => ancestor.RevalidationIds.Length == 0)), work.Length);
    }

    private static JsonArray IdArray(IEnumerable<Guid> ids) => new(ids.Select(id => (JsonNode?)JsonValue.Create(id)).ToArray());
}
