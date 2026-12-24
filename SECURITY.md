# Security

Please report vulnerabilities privately: Security tab, "Report a vulnerability". Do not open a public issue.

## What the design protects

- The dashboard answers only the shop PC, checks the Host name, and requires a custom header for changes.
- Uploads must start like a PDF, are size limited and rate limited, and are stored under random names.
- Online uploads are end-to-end encrypted (ECDH P-256 and AES-256-GCM) and bound to the shop ID.
- The shop's relay key is encrypted for the Windows user account.

## Known limits

- Same-Wi-Fi uploads use plain HTTP, so someone else on that network could read them.
- Anyone with a shop's link can send it a document. The owner approves each print.
- PDFs are rendered by the engine built into Windows. Keep Windows updated.
- The exe is not code-signed.
