using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace PrintDrop;

public sealed record JobOptions(string Name, int Copies, bool Color, bool Duplex);

public sealed record Job(string Id, string Name, int Copies, bool Color, bool Duplex, string Source, DateTime ReceivedAt)
{
    public string Status { get; set; } = "waiting"; // waiting | printing | sent | failed
    public string? Error { get; set; }
}

/// <summary>Waiting documents. Files are named by a random ID, never by anything a customer sent.</summary>
public sealed class JobStore
{
    public const int MaxBytes = 20 * 1024 * 1024;
    private const int MaxWaiting = 50;
    private readonly Dictionary<string, Job> _jobs = new();
    private readonly string _dir;

    public JobStore(string dataDir)
    {
        _dir = Path.Combine(dataDir, "jobs");
        // The queue lives in memory, so files left over from a previous run are removed.
        if (Directory.Exists(_dir)) Directory.Delete(_dir, true);
        Directory.CreateDirectory(_dir);
    }

    public string PathOf(string id) => Path.Combine(_dir, id + ".pdf");

    public Job Add(JobOptions options, byte[] pdf, string source)
    {
        if (pdf.Length > MaxBytes) throw new InvalidDataException("File too large");
        if (pdf.Length < 5 || Encoding.ASCII.GetString(pdf, 0, 5) != "%PDF-") throw new InvalidDataException("Only PDF files are accepted");
        var name = new string((options.Name ?? "").Where(c => !char.IsControl(c)).Take(40).ToArray()).Trim();
        lock (_jobs)
        {
            if (_jobs.Values.Count(j => j.Status == "waiting") >= MaxWaiting) throw new InvalidDataException("The shop queue is full");
            var job = new Job(Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant(),
                name.Length == 0 ? "Customer" : name, Math.Clamp(options.Copies, 1, 50), options.Color, options.Duplex, source, DateTime.Now);
            File.WriteAllBytes(PathOf(job.Id), pdf);
            _jobs[job.Id] = job;
            return job;
        }
    }

    public List<Job> All()
    {
        lock (_jobs) return _jobs.Values.OrderByDescending(j => j.ReceivedAt).ToList();
    }

    /// <summary>Atomically takes a waiting or failed job, so one job cannot be printed twice by double clicks.</summary>
    public Job? Claim(string id)
    {
        lock (_jobs)
        {
            if (!_jobs.TryGetValue(id, out var job) || job.Status is not ("waiting" or "failed")) return null;
            job.Status = "printing";
            job.Error = null;
            return job;
        }
    }

    public void Finish(Job job, Exception? error)
    {
        lock (_jobs)
        {
            job.Status = error is null ? "sent" : "failed";
            job.Error = error?.Message;
            if (error is null) File.Delete(PathOf(job.Id));
        }
    }

    public bool Remove(string id)
    {
        lock (_jobs)
        {
            if (!_jobs.TryGetValue(id, out var job) || job.Status == "printing") return false;
            File.Delete(PathOf(id));
            return _jobs.Remove(id);
        }
    }
}

/// <summary>Opens blobs made by web/crypto.js.</summary>
public static class Envelope
{
    public static (JobOptions Options, byte[] Pdf) Open(ECDiffieHellman shopKey, string shopId, byte[] blob)
    {
        if (blob.Length < 65 + 12 + 16 + 4 || blob[0] != 4) throw new InvalidDataException("Not an encrypted job");
        using var sender = ECDiffieHellman.Create(new ECParameters
        {
            Curve = ECCurve.NamedCurves.nistP256,
            Q = new ECPoint { X = blob[1..33], Y = blob[33..65] },
        });
        var key = shopKey.DeriveKeyFromHash(sender.PublicKey, HashAlgorithmName.SHA256);
        var plain = new byte[blob.Length - 77 - 16];
        using (var aes = new AesGcm(key, 16))
            aes.Decrypt(blob.AsSpan(65, 12), blob.AsSpan(77, plain.Length), blob.AsSpan(blob.Length - 16), plain, Encoding.UTF8.GetBytes(shopId));

        var metaLength = BitConverter.ToInt32(plain, 0);
        if (metaLength < 0 || metaLength > Math.Min(4096, plain.Length - 4)) throw new InvalidDataException("Bad job metadata");
        var options = JsonSerializer.Deserialize<JobOptions>(plain.AsSpan(4, metaLength), JsonSerializerOptions.Web)
            ?? throw new InvalidDataException("Bad job metadata");
        return (options, plain[(4 + metaLength)..]);
    }

    public static string PublicKey(ECDiffieHellman key)
    {
        var q = key.ExportParameters(false).Q;
        return Convert.ToBase64String([4, .. q.X!, .. q.Y!]).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }
}
