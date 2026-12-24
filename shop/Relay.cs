using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace PrintDrop;

public sealed record RelayAccount(string Url, string Id, string Token, string Key);

/// <summary>Optional online uploads. The account and private key are encrypted for this Windows user (DPAPI).</summary>
public sealed class Relay(JobStore jobs, string dataDir, ILogger<Relay> log) : BackgroundService
{
    private readonly string _file = Path.Combine(dataDir, "relay.bin");
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(60), MaxResponseContentBufferSize = 22 * 1024 * 1024 };
    private readonly HashSet<string> _seen = new(); // refuses a blob delivered twice
    private RelayAccount? _account;

    public string? LastError { get; private set; }

    public string? CustomerLink
    {
        get
        {
            if (_account is null) return null;
            using var key = LoadKey(_account);
            return $"{_account.Url}/#s={_account.Id}&k={Envelope.PublicKey(key)}";
        }
    }

    public async Task ConnectAsync(string url)
    {
        url = url.Trim().TrimEnd('/');
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || !(uri.Scheme == "https" || (uri.Scheme == "http" && uri.IsLoopback)))
            throw new InvalidDataException("The relay address must start with https://");
        var response = await _http.PostAsync($"{url}/api/shops", null);
        response.EnsureSuccessStatusCode();
        var shop = await response.Content.ReadFromJsonAsync<JsonElement>();
        using var key = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        _account = new RelayAccount(url, shop.GetProperty("id").GetString()!, shop.GetProperty("token").GetString()!,
            Convert.ToBase64String(key.ExportPkcs8PrivateKey()));
        File.WriteAllBytes(_file, ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(_account), null, DataProtectionScope.CurrentUser));
    }

    public void Disconnect()
    {
        _account = null;
        File.Delete(_file);
    }

    private static ECDiffieHellman LoadKey(RelayAccount account)
    {
        var key = ECDiffieHellman.Create();
        key.ImportPkcs8PrivateKey(Convert.FromBase64String(account.Key), out _);
        return key;
    }

    protected override async Task ExecuteAsync(CancellationToken stop)
    {
        try
        {
            if (File.Exists(_file))
                _account = JsonSerializer.Deserialize<RelayAccount>(ProtectedData.Unprotect(File.ReadAllBytes(_file), null, DataProtectionScope.CurrentUser));
        }
        catch (Exception e) when (e is CryptographicException or JsonException)
        {
            log.LogWarning("Saved relay account could not be read; connect again.");
        }

        while (!stop.IsCancellationRequested)
        {
            if (_account is { } account)
            {
                try { await PollAsync(account, stop); LastError = null; }
                catch (Exception e) when (!stop.IsCancellationRequested) { LastError = e.Message; }
            }
            try { await Task.Delay(TimeSpan.FromSeconds(3), stop); }
            catch (OperationCanceledException) { }
        }
    }

    private async Task PollAsync(RelayAccount account, CancellationToken stop)
    {
        async Task<HttpResponseMessage> Call(HttpMethod method, string path)
        {
            using var request = new HttpRequestMessage(method, $"{account.Url}/api/shops/{account.Id}/jobs{path}");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", account.Token);
            var response = await _http.SendAsync(request, stop);
            response.EnsureSuccessStatusCode();
            return response;
        }

        var list = await (await Call(HttpMethod.Get, "")).Content.ReadFromJsonAsync<JsonElement>(stop);
        using var key = LoadKey(account);
        foreach (var item in list.GetProperty("jobs").EnumerateArray())
        {
            var id = item.GetString()!;
            if (id.Length != 32 || !id.All(char.IsAsciiHexDigit)) continue;
            var blob = await (await Call(HttpMethod.Get, "/" + id)).Content.ReadAsByteArrayAsync(stop);
            var digest = Convert.ToHexString(SHA256.HashData(blob));
            if (!_seen.Contains(digest))
            {
                try
                {
                    var (options, pdf) = Envelope.Open(key, account.Id, blob);
                    jobs.Add(options, pdf, "online");
                    _seen.Add(digest);
                }
                catch (Exception e) when (e is CryptographicException or InvalidDataException or JsonException)
                {
                    // A full queue is temporary: leave the blob on the relay and try again later.
                    if (e.Message == "The shop queue is full") return;
                    log.LogWarning("Discarded an unreadable online upload: {Reason}", e.Message);
                }
            }
            await Call(HttpMethod.Delete, "/" + id);
        }
    }
}
