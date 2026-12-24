using System.Drawing;
using System.Drawing.Printing;
using Windows.Data.Pdf;
using Windows.Storage;
using Windows.Storage.Streams;

namespace PrintDrop;

/// <summary>Renders with the PDF engine built into Windows and prints through the normal driver.</summary>
public static class Printer
{
    private const int MaxPages = 200;
    private const double Dpi = 200;

    public static async Task PrintAsync(string path, Job job, string? printerName, string? outputFile = null)
    {
        var pdf = await PdfDocument.LoadFromFileAsync(await StorageFile.GetFileFromPathAsync(Path.GetFullPath(path)));
        if (pdf.PageCount == 0 || pdf.PageCount > MaxPages) throw new InvalidOperationException($"Document must have 1 to {MaxPages} pages");

        using var document = new PrintDocument();
        document.DocumentName = "PrintDrop-" + job.Id;
        document.PrintController = new StandardPrintController(); // no progress popup
        var settings = document.PrinterSettings;
        if (!string.IsNullOrEmpty(printerName)) settings.PrinterName = printerName;
        if (!settings.IsValid) throw new InvalidOperationException("The selected printer is not available");
        if (job.Duplex && !settings.CanDuplex) throw new InvalidOperationException("This printer cannot print on both sides");
        settings.Copies = (short)job.Copies;
        settings.Collate = true;
        settings.Duplex = job.Duplex ? Duplex.Vertical : Duplex.Simplex;
        document.DefaultPageSettings.Color = job.Color;
        if (outputFile is not null)
        {
            settings.PrintToFile = true;
            settings.PrintFileName = Path.GetFullPath(outputFile);
        }

        uint index = 0;
        document.QueryPageSettings += (_, e) =>
        {
            using var page = pdf.GetPage(index);
            e.PageSettings.Landscape = page.Size.Width > page.Size.Height;
        };
        document.PrintPage += (_, e) =>
        {
            using var page = pdf.GetPage(index);
            using var stream = new InMemoryRandomAccessStream();
            var scale = Math.Min(Dpi / 96, 3000 / Math.Max(page.Size.Width, page.Size.Height));
            page.RenderToStreamAsync(stream, new PdfPageRenderOptions { DestinationWidth = (uint)(page.Size.Width * scale) })
                .AsTask().GetAwaiter().GetResult();
            using var image = new Bitmap(stream.AsStreamForRead());
            var area = e.PageBounds;
            var fit = Math.Min((double)area.Width / image.Width, (double)area.Height / image.Height);
            int width = (int)(image.Width * fit), height = (int)(image.Height * fit);
            e.Graphics!.DrawImage(image, (area.Width - width) / 2, (area.Height - height) / 2, width, height);
            e.HasMorePages = ++index < pdf.PageCount;
        };
        await Task.Run(document.Print);
    }

    public static string[] Installed() => PrinterSettings.InstalledPrinters.Cast<string>().ToArray();
}
