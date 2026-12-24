# PrintDrop

Free, open-source print-shop software. A customer scans a QR code, sends a PDF, and the shop prints it.

## For shop owners

1. Download `PrintDrop.exe` from this repository's Releases page. Nothing else to install.
2. Run it. Windows may warn that the publisher is unknown (the exe is not code-signed yet). Allow it through the firewall on **private networks** only.
3. The dashboard opens in your browser. Pick your printer and print the QR code.
4. Customers join your Wi-Fi, scan, and upload. You press **Print**.

This works with no internet connection.

**Wi-Fi advice**

- Use a password-protected network. Same-Wi-Fi uploads are not separately encrypted.
- "Guest" networks often block devices from reaching each other ("client isolation"). Turn that off for the network customers use.

**Good to know**

- Waiting documents are lost when you close PrintDrop. Each file is deleted once it is sent to the printer; leftovers are deleted at the next start.
- "Sent" means Windows accepted the job. Paper-out and jam tracking is not built yet.
- Nothing prints until you press **Print**. Collect cash first.

## Online uploads (optional)

For customers who are not on your Wi-Fi. Each shop gets a random ID and its own encryption key.
The file is encrypted in the customer's browser and only your PC can open it.

```
customer browser --encrypted--> relay (holds it up to 1 hour) <--polls-- shop PC
```

The relay cannot read documents. It does serve the upload page, so whoever runs it must be trusted
not to change that page.

## Hosting a relay

```
npm run relay
```

| Variable | Meaning |
|---|---|
| `PORT`, `HOST` | Where to listen (default `127.0.0.1:8787`) |
| `DATA_DIR` | Where to keep shops and waiting uploads |
| `TRUST_PROXY=1` | Set only behind your own reverse proxy, so rate limits use the real client address |
| `REQUIRE_ACTIVATION=1` | New shops stay off until you activate them |
| `ADMIN_TOKEN` | Long random secret for activating shops |

It must sit behind HTTPS (a reverse proxy or a tunnel); browsers refuse to encrypt on plain HTTP.

**Fees.** The software is free. A relay operator may charge for hosting: set `REQUIRE_ACTIVATION=1`
and, after a shop pays, activate it:

```
curl -X POST https://your-relay/api/admin/shops/SHOP_ID -H "Authorization: Bearer $ADMIN_TOKEN" -d '{"active":true}'
```

Payment collection is not built in. Under the MIT license anyone may also run their own relay for free.

## Development

Windows, .NET 9 SDK and Node 22 or newer.

```
npm run build
npm test
npm run publish
```

| Folder | What |
|---|---|
| `shop/` | Windows app (.NET): local web server, queue, printing, dashboard |
| `web/` | Customer upload page, shared by both modes |
| `relay/` | Online relay (Node, no dependencies) |
| `test/` | End-to-end tests |

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
