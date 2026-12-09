using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;

internal static class TrialLauncher
{
    private static string Quote(string value)
    {
        value = Regex.Replace(value, @"(\\*)""", "$1$1\\\"");
        return "\"" + Regex.Replace(value, @"(\\+)$", "$1$1") + "\"";
    }

    private static int Main(string[] args)
    {
        var parent = Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar);
        var directory = Path.Combine(parent, "orca-superagent-" + Guid.NewGuid().ToString("N"));
        int result = 1;
        try
        {
            Directory.CreateDirectory(directory);
            Console.WriteLine("Preparing Orca Super-agent setup...");
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("OrcaTrial.zip"))
            using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
            {
                archive.ExtractToDirectory(directory);
            }

            var script = Path.Combine(directory, "install.ps1");
            var powerShell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            var installerArgs = new[] { "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", script, "-ApprovePlugin" };
            var start = new ProcessStartInfo(powerShell, string.Join(" ", installerArgs.Concat(args).Select(Quote)))
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            using (var installer = Process.Start(start))
            {
                installer.OutputDataReceived += (_, line) => { if (line.Data != null) Console.WriteLine(line.Data); };
                installer.ErrorDataReceived += (_, line) => { if (line.Data != null) Console.Error.WriteLine(line.Data); };
                installer.BeginOutputReadLine();
                installer.BeginErrorReadLine();
                installer.WaitForExit();
                result = installer.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
        }
        finally
        {
            try
            {
                if (Path.GetDirectoryName(directory) == parent && Directory.Exists(directory) &&
                    (File.GetAttributes(directory) & FileAttributes.ReparsePoint) == 0)
                {
                    Directory.Delete(directory, true);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        if (result != 0 && !Console.IsInputRedirected)
        {
            Console.Error.WriteLine("Orca setup exited with code {0}. Press Enter to close.", result);
            Console.ReadLine();
        }
        return result;
    }
}
