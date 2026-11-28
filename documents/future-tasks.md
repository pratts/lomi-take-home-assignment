# Future Tasks

- Settings switch to auto-approve (go live without review) when an identical-text version arrives. Default off; the current behavior always requires review.
- Reviewer locking or conflict detection for concurrent reviewers on the same document.
- Move `parsed_text` to object storage at scale.
- Python PDF/OCR sidecar behind the `PdfTextExtractor` interface if scanned documents appear.
- Real identity provider (replace the local JWT issuer); user registration and admin UI.
- Streaming (SSE) instead of polling for status updates.
- Terraform for deployment.
