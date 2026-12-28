using System;
using System.IO;

// Only the two read responses expected during preparation of a synthetic project.
internal static class FixtureCli
{
    private static int Main(string[] args)
    {
        var id = Environment.GetEnvironmentVariable("S4_FIXTURE");
        var project = Environment.GetEnvironmentVariable("S4_PROJECT");
        var log = Environment.GetEnvironmentVariable("S4_CLI_LOG");
        var command = String.Join("\n", args);
        string reply, action;
        if (command == "--environment\nlocal\nstatus\n--json") {
            reply = "{\"ok\":true,\"result\":{\"runtime\":{\"reachable\":true}}}";
            action = "status";
        } else if (command == "--environment\nlocal\nrepo\nshow\n--repo\npath:" + project + "\n--json") {
            reply = "{\"ok\":true,\"result\":{\"repo\":{\"id\":\"synthetic-" + id + "\"}}}";
            action = "repo-show";
        } else {
            File.AppendAllText(log, id + " rejected\n");
            return 2;
        }
        File.AppendAllText(log, id + " " + action + "\n");
        Console.WriteLine(reply);
        return 0;
    }
}
