import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { keys } from "../api/hooks";
import { ApiError } from "../api/errors";
import { uploadNewDocument } from "../api/uploads";
import type { DocumentType } from "../api/types";
import { TYPE_LABEL } from "../lib";

const MAX_BYTES = 10 * 1024 * 1024;

export function UploadPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [type, setType] = useState<DocumentType>("invoice");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function pick(f: File | null) {
    setError(null);
    if (f && f.type !== "application/pdf" && !f.name.toLowerCase().endsWith(".pdf")) return setError("Choose a PDF file.");
    if (f && f.size > MAX_BYTES) return setError("That file is larger than 10 MB.");
    setFile(f);
    if (f && !title) setTitle(f.name.replace(/\.pdf$/i, ""));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const { documentId } = await uploadNewDocument({ type, title: title.trim(), file });
      await qc.invalidateQueries({ queryKey: keys.documents });
      navigate(`/documents/${encodeURIComponent(documentId)}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Upload failed. Try again.");
      setBusy(false);
    }
  }

  return (
    <form className="upload" onSubmit={(e) => void submit(e)}>
      <h1>Upload a document</h1>
      <label>
        Type
        <select value={type} onChange={(e) => setType(e.target.value as DocumentType)}>
          {(Object.keys(TYPE_LABEL) as DocumentType[]).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
      </label>
      <label>
        PDF file
        <input type="file" accept="application/pdf,.pdf" onChange={(e) => pick(e.target.files?.[0] ?? null)} required />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="muted">Extraction starts right after the upload. You can leave this page; its status is shown in the list.</p>
      <button type="submit" className="primary" disabled={busy || !file || !title.trim()}>
        {busy ? "Uploading…" : "Upload"}
      </button>
    </form>
  );
}
