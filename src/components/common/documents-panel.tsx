import { Suspense, lazy, useRef, useState } from "react";
import { FileText, Upload, Trash2, Download, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintTooltip } from "@/components/ui/tooltip";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/common/empty-state";
import { InlineError } from "@/components/common/inline-error";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { LoadingSpinner } from "@/components/common/loading-spinner";
import { LoadingRegion } from "@/components/common/loading-region";
import {
  getDocumentDownloadUrl,
  useDeleteDocument,
  useDocuments,
  useUploadDocument,
  type DocumentPurpose,
} from "@/hooks/use-documents";
import { useAuth } from "@/hooks/use-auth";
import { getErrorMessage } from "@/lib/utils";
import { formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { INGEST_FILE_ACCEPT } from "@/lib/ingest-source";
import type { Document } from "@/types";

// The viewer pulls in DOMPurify and the PDF viewer; fetch it on first open, not with the page.
const DocumentViewerDialog = lazy(() =>
  import("@/components/common/document-viewer-dialog").then((m) => ({
    default: m.DocumentViewerDialog,
  })),
);

interface DocumentsPanelProps {
  /** One of the approved polymorphic parent types (`documents_entity_type_check`, 0040/0055). */
  entityType: "docket_matter" | "judgment" | "case_law" | "quick_code" | "bench_note" | "statute";
  entityId: string;
  /**
   * Whether the caller is currently allowed to attach documents here per
   * the live `documents` INSERT policy (e.g. canonical Case Law can only
   * be attached to by an admin — a personal-research owner or a
   * discoverable-research viewer cannot). Defaults to true for parent
   * types where the page context already guarantees edit access (a
   * magistrate's own Quick Codes/Bench Notes, for instance). When false,
   * the Upload control is hidden rather than shown-then-denied by RLS.
   */
  canUpload?: boolean;
  /** Fires after a successful upload with the original File and the created `documents` row — lets a caller run entity-specific follow-up (e.g. the Judgment detail page's automatic tag/category proposal) without teaching this shared component about any one entity type. */
  onUploaded?: (file: File, doc: Document) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Shared attachment UI for every polymorphic Document parent — see
 * `src/hooks/use-documents.ts` for the underlying upload/list/delete
 * logic (Storage-API-first deletion order, orphan cleanup on partial
 * upload failure). One implementation instead of duplicating this
 * across Docket/Judgment/Case Law/Quick Code/Bench Note detail pages.
 */
const DOCKET_PURPOSE_OPTIONS: { value: DocumentPurpose; label: string }[] = [
  { value: "attachment", label: "Attachment" },
  { value: "ruling", label: "Ruling" },
  { value: "judgment", label: "Judgment" },
];

const PURPOSE_BADGE_LABEL: Partial<Record<DocumentPurpose, string>> = {
  ruling: "Ruling",
  judgment: "Judgment",
};

export function DocumentsPanel({
  entityType,
  entityId,
  canUpload = true,
  onUploaded,
}: DocumentsPanelProps) {
  const { user } = useAuth();
  const { data, isPending, isError, error, refetch } = useDocuments(entityType, entityId);
  const upload = useUploadDocument(entityType, entityId);
  const del = useDeleteDocument(entityType, entityId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pendingDelete, setPendingDelete] = useState<Document | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [viewingDoc, setViewingDoc] = useState<Document | null>(null);
  // Stays mounted after the first open so the dialog keeps its close animation.
  const [viewerMounted, setViewerMounted] = useState(false);
  if (viewingDoc && !viewerMounted) setViewerMounted(true);
  // Ruling/Judgment is a docket_matter-only concept (0074) — the type
  // picker only appears there, and always resets to the generic default
  // rather than silently remembering the last choice across uploads.
  const [uploadPurpose, setUploadPurpose] = useState<DocumentPurpose>("attachment");
  const isDocketMatter = entityType === "docket_matter";
  const visibleDocs = (data ?? []).filter(
    (doc) => doc.purpose !== "identification_photo" && doc.purpose !== "cover",
  );

  async function handleDownload(doc: Document) {
    setDownloadingId(doc.id);
    try {
      const url = await getDocumentDownloadUrl(doc.file_path);
      const link = document.createElement("a");
      link.href = url;
      link.download = doc.file_name || "document";
      link.rel = "noopener";
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <div className="mt-4 space-y-4">
      {canUpload && (
        <div className="flex flex-wrap justify-end gap-2">
          {isDocketMatter && (
            <Select
              className="w-40"
              value={uploadPurpose}
              onChange={(e) => setUploadPurpose(e.target.value as DocumentPurpose)}
              aria-label="Document type"
            >
              {DOCKET_PURPOSE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept={INGEST_FILE_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                upload.mutate(isDocketMatter ? { file, purpose: uploadPurpose } : file, {
                  onSuccess: (doc) => onUploaded?.(file, doc),
                });
              }
              e.target.value = "";
              setUploadPurpose("attachment");
            }}
          />
          <Button
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={upload.isPending}
          >
            {upload.isPending ? (
              <LoadingSpinner className="text-current" size={16} />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            Upload document
          </Button>
        </div>
      )}

      {isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : isError ? (
        <InlineError error={error} onRetry={() => void refetch()} />
      ) : !visibleDocs || visibleDocs.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No documents attached"
          description={
            canUpload
              ? "Upload PDFs, Word files, Markdown, text or images for this record."
              : "Nothing has been attached here."
          }
        />
      ) : (
        <Table aria-label="Attached documents">
          <TableHeader>
            <TableRow>
              <TableHead>File</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Uploaded</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleDocs.map((doc) => (
              <TableRow key={doc.id}>
                <TableCell className="font-medium text-foreground">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setViewingDoc(doc)}
                      className="truncate text-left hover:underline"
                      aria-label={`View ${doc.file_name}`}
                    >
                      {doc.file_name}
                    </button>
                    {PURPOSE_BADGE_LABEL[doc.purpose as DocumentPurpose] && (
                      <Badge variant="secondary" className="shrink-0 text-[10px]">
                        {PURPOSE_BADGE_LABEL[doc.purpose as DocumentPurpose]}
                      </Badge>
                    )}
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {formatBytes(doc.file_size)}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {formatDate(doc.created_at)}
                </TableCell>
                <TableCell className="text-right">
                  <HintTooltip label={`View ${doc.file_name}`}>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`View ${doc.file_name}`}
                      onClick={() => setViewingDoc(doc)}
                    >
                      <Eye className="h-4 w-4" />
                    </Button>
                  </HintTooltip>
                  <HintTooltip label={`Download ${doc.file_name}`}>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Download ${doc.file_name}`}
                      disabled={downloadingId === doc.id}
                      onClick={() => void handleDownload(doc)}
                    >
                      {downloadingId === doc.id ? (
                        <LoadingSpinner size={16} />
                      ) : (
                        <Download className="h-4 w-4" />
                      )}
                    </Button>
                  </HintTooltip>
                  {doc.uploaded_by === user?.id && (
                    <HintTooltip label={`Delete ${doc.file_name}`}>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${doc.file_name}`}
                        onClick={() => setPendingDelete(doc)}
                      >
                        <Trash2 className="h-4 w-4 text-destructive-text" />
                      </Button>
                    </HintTooltip>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <AlertDialog
        open={!!pendingDelete}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title="Delete this document?"
        description={
          pendingDelete
            ? `"${pendingDelete.file_name}" will be deleted for good. This can't be undone.`
            : undefined
        }
        confirmLabel="Delete"
        isConfirming={del.isPending}
        onConfirm={() => {
          if (pendingDelete) {
            del.mutate(
              { id: pendingDelete.id, file_path: pendingDelete.file_path },
              { onSuccess: () => setPendingDelete(null) },
            );
          }
        }}
      />

      {viewerMounted ? (
        <Suspense
          fallback={
            <LoadingRegion
              label="Opening document"
              className="fixed inset-0 z-dialog grid place-items-center bg-black/80"
            >
              <LoadingSpinner />
            </LoadingRegion>
          }
        >
          <DocumentViewerDialog
            document={viewingDoc}
            open={!!viewingDoc}
            onOpenChange={(open) => !open && setViewingDoc(null)}
            onDownload={(d) => void handleDownload(d)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
