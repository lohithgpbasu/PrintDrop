using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Http.Features;
using PrintDrop;
using QRCoder;

string? Arg(string name)
{
    var i = Array.IndexOf(args, name);
    return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
}

var dataDir = Arg("--data") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PrintDrop");
Directory.CreateDirectory(dataDir);
var port = int.Parse(Arg("--port") ?? "5080");
var bind = IPAddress.Parse(Arg("--bind") ?? "0.0.0.0");
var printTo = Arg("--print-to"); // testing: print into files in this folder instead of on paper

using var single = new Mutex(true, $"Local\\PrintDrop-{port}", out var first);
if (!first) { Console.WriteLine("PrintDrop is already running."); return; }

var builder = WebApplication.CreateBuilder();
builder.Logging.SetMinimumLevel(LogLevel.Warning);
builder.WebHost.ConfigureKestrel(o =>
{
    o.Listen(bind, port);
    o.Limits.MaxRequestBodySize = JobStore.MaxBytes;
});
var jobs = new JobStore(dataDir);
builder.Services.AddSingleton(jobs);
builder.Services.AddSingleton(sp => new Relay(jobs, dataDir, sp.GetRequiredService<ILogger<Relay>>()));
builder.Services.AddHostedService(sp => sp.GetRequiredService<Relay>());
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = 429;
    o.AddPolicy("upload", ctx => RateLimitPartition.GetFixedWindowLimiter(ctx.Connection.RemoteIpAddress?.ToString() ?? "",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1) }));
});
var app = builder.Build();

var relay = app.Services.GetRequiredService<Relay>();
var printerFile = Path.Combine(dataDir, "printer.txt");
string? Selected() => File.Exists(printerFile) ? File.ReadAllText(printerFile) : null;

IResult Asset(string name, string type) => Results.Stream(Assembly.GetExecutingAssembly().GetManifestResourceStream(name)!, type);

// The dashboard answers only this PC. The Host check stops DNS rebinding, and the
// custom header stops other websites from submitting requests to it.
bool Local(HttpContext c) =>
    c.Connection.RemoteIpAddress is { } ip && IPAddress.IsLoopback(ip) && c.Request.Host.Host is "localhost" or "127.0.0.1";

app.Use(async (c, next) =>
{
    // Routing ignores letter case, so these checks must too (PathString comparisons do).
    var isApi = c.Request.Path.StartsWithSegments("/admin");
    var admin = isApi || c.Request.Path.StartsWithSegments("/dashboard") || c.Request.Path.StartsWithSegments("/dashboard.js");
    if (admin && !Local(c)) { c.Response.StatusCode = 403; return; }
    if (isApi && c.Request.Method != "GET" && c.Request.Headers["X-PrintDrop"] != "1") { c.Response.StatusCode = 403; return; }
    c.Response.Headers.XContentTypeOptions = "nosniff";
    c.Response.Headers.XFrameOptions = "DENY";
    await next();
});
app.UseRateLimiter();

// Customer side (reachable from the shop Wi-Fi).
app.MapGet("/", () => Asset("index.html", "text/html; charset=utf-8"));
app.MapGet("/app.js", () => Asset("app.js", "text/javascript"));
app.MapGet("/crypto.js", () => Asset("crypto.js", "text/javascript"));
app.MapPost("/api/upload", async (HttpContext c, string name, int copies, bool color, bool duplex) =>
{
    try
    {
        using var body = new MemoryStream();
        await c.Request.Body.CopyToAsync(body);
        jobs.Add(new JobOptions(name, copies, color, duplex), body.ToArray(), "wifi");
        return Results.Ok(new { ok = true });
    }
    catch (InvalidDataException e) { return Results.BadRequest(new { error = e.Message }); }
    catch (BadHttpRequestException) { return Results.BadRequest(new { error = "File too large" }); }
}).RequireRateLimiting("upload");

// Shop side (this PC only).
app.MapGet("/dashboard", () => Asset("dashboard.html", "text/html; charset=utf-8"));
app.MapGet("/dashboard.js", () => Asset("dashboard.js", "text/javascript"));
app.MapGet("/admin/state", () => Results.Ok(new
{
    jobs = jobs.All(),
    printers = Printer.Installed(),
    printer = Selected(),
    wifiLinks = LanAddresses().Select(ip => $"http://{ip}:{port}/"),
    onlineLink = relay.CustomerLink,
    onlineError = relay.LastError,
}));
app.MapGet("/admin/qr", (string text) =>
{
    using var data = QRCodeGenerator.GenerateQrCode(text[..Math.Min(text.Length, 500)], QRCodeGenerator.ECCLevel.M);
    return Results.File(new PngByteQRCode(data).GetGraphic(8), "image/png");
});
app.MapPost("/admin/printer", (string name) =>
{
    if (!Printer.Installed().Contains(name)) return Results.BadRequest();
    File.WriteAllText(printerFile, name);
    return Results.Ok();
});
app.MapPost("/admin/jobs/{id}/print", async (string id) =>
{
    if (jobs.Claim(id) is not { } job) return Results.Conflict();
    try
    {
        await Printer.PrintAsync(jobs.PathOf(id), job, Selected(), printTo is null ? null : Path.Combine(printTo, id + ".pdf"));
        jobs.Finish(job, null);
    }
    catch (Exception e) { jobs.Finish(job, e); }
    return Results.Ok(job);
});
app.MapDelete("/admin/jobs/{id}", (string id) => jobs.Remove(id) ? Results.Ok() : Results.NotFound());
app.MapPost("/admin/online", async (string url) =>
{
    try { await relay.ConnectAsync(url); return Results.Ok(); }
    catch (Exception e) when (e is InvalidDataException or HttpRequestException or TaskCanceledException)
    {
        return Results.BadRequest(new { error = e.Message });
    }
});
app.MapDelete("/admin/online", () => { relay.Disconnect(); return Results.Ok(); });

await app.StartAsync();
var dashboard = $"http://localhost:{port}/dashboard";
Console.WriteLine($"PrintDrop is running. Dashboard: {dashboard}");
Console.WriteLine("Keep this window open while the shop is open.");
if (!args.Contains("--no-browser")) Process.Start(new ProcessStartInfo(dashboard) { UseShellExecute = true });
await app.WaitForShutdownAsync();

static IEnumerable<string> LanAddresses() =>
    NetworkInterface.GetAllNetworkInterfaces()
        .Where(n => n.OperationalStatus == OperationalStatus.Up && n.GetIPProperties().GatewayAddresses.Count > 0)
        .SelectMany(n => n.GetIPProperties().UnicastAddresses)
        .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(a.Address))
        .Select(a => a.Address.ToString());
