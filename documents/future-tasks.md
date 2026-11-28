# Future Tasks

- Settings switch to auto-approve (go live without review) when an identical-text version arrives. Default off; the current behavior always requires review.
- Reviewer locking or conflict detection for concurrent reviewers on the same document.
- Move `parsed_text` to object storage at scale.
- Python PDF/OCR sidecar behind the `PdfTextExtractor` interface if scanned documents appear.
- Real identity provider (replace the local JWT issuer); user registration and admin UI.
- Streaming (SSE) instead of polling for status updates.
- Terraform for deployment.
- Run the containers with `read_only` filesystems and a non-root user on named volumes (today they run as the host user so `./data` stays yours).
- Carry over a reviewed gap ("confirmed missing") when the surrounding text is provably unchanged.
- Compare against more than the previous version (e.g. the last *live* version) when versions fail or are skipped.
