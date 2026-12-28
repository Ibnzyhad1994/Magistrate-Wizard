import { useState } from "react";
import { useParams, useNavigate, useSearchParams, Link } from "react-router-dom";
import { toast } from "sonner";
import { Pencil, Trash2, RotateCcw, StickyNote } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { PageError, PageNotFound } from "@/components/browse/page-error";
import { Alert } from "@/components/ui/alert";
import { AlertDialog } from "@/components/ui/alert-dialog";
import {
  useBinDocketMatter,
  useDocketMatter,
  usePurgeDocketMatter,
  useRestoreDocketMatter,
} from "@/hooks/docket/use-docket-matters";
import { formatDateTime } from "@/lib/utils";
import { isNotFoundError, recordIdOrUndefined } from "@/lib/record-id";
import { docketBinDaysLabel, docketBinPurgeAt, isDocketMatterBinned } from "@/lib/docket-bin";
import { OverviewSection } from "@/pages/docket/sections/overview-section";
import { PartiesSection } from "@/pages/docket/sections/parties-section";
import { TagsSection } from "@/pages/docket/sections/tags-section";
import { JudgmentsSection } from "@/pages/docket/sections/judgments-section";
import { CaseLawSection } from "@/pages/docket/sections/case-law-section";
import { DocumentsPanel } from "@/components/common/documents-panel";
import { BookmarkToggle } from "@/components/common/bookmark-toggle";
import { CreateBenchNoteDialog } from "@/components/bench-notes/create-bench-note-dialog";
import { Billboard } from "@/components/browse";
import { useSignedUrls } from "@/hooks/use-signed-urls";
import { SharingSection } from "@/pages/docket/sections/sharing-section";
import { EditDocketMatterDetailsDialog } from "@/pages/docket/edit-docket-matter-details-dialog";
import { ROUTES } from "@/routes/paths";
import { useBackNav } from "@/hooks/use-back-nav";
import { usePageTitle } from "@/hooks/use-page-title";
import { useDocketMatterAccess } from "@/hooks/docket/use-docket-matter-access";

const MATTER_TABS = [
  "overview",
  "parties",
  "tags",
  "judgments",
  "case-law",
  "documents",
  "sharing",
] as const;

export default function DocketMatterDetailPage() {
  const { id: idParam } = useParams<{ id: string }>();
  const id = recordIdOrUndefined(idParam);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab") ?? "overview";
  const tab = (MATTER_TABS as readonly string[]).includes(tabParam) ? tabParam : "overview";
  const back = useBackNav(ROUTES.docket, "Back to Docket");
  const { data: matter, isPending, isError, error, refetch } = useDocketMatter(id);
  usePageTitle(matter?.matter_title ?? null);
  const { data: access } = useDocketMatterAccess(id);
  const { data: coverUrls } = useSignedUrls([matter?.cover_image_path]);
  const [editOpen, setEditOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [purgeOpen, setPurgeOpen] = useState(false);

  const canEdit = access?.canEdit ?? false;
  const canManage = access?.canManage ?? false;
  const isBinned = matter ? isDocketMatterBinned(matter) : false;
  const liveEdit = canEdit && !isBinned;
  const binMatter = useBinDocketMatter(matter?.id ?? "");
  const restoreMatter = useRestoreDocketMatter(matter?.id);
  const purgeMatter = usePurgeDocketMatter(matter?.id);

  /**
   * Undo rather than confirm. Binning is already reversible by design —
   * the matter sits restorable for seven days — so a modal asking "are
   * you sure?" charged routine work an extra click for a safety net that
   * already existed. This follows the pattern the board's own stage
   * changes use (docket-procedure-log.ts): act immediately, offer a real
   * revert. Permanent deletion below keeps its confirmation, because that
   * one genuinely is a one-way door.
   */
  function handleMoveToBin() {
    if (!matter) return;
    const id = matter.id;
    binMatter.mutate(undefined, {
      onSuccess: () => {
        toast.success("Moved to the bin.", {
          duration: 10000,
          description: "It will be permanently deleted after 7 days.",
          action: {
            label: "Undo",
            onClick: () => restoreMatter.mutate(id),
          },
        });
      },
    });
  }

  const notFound = (
    <PageNotFound
      message="This matter doesn't exist, or you don't currently have access to it."
      back={back}
    />
  );

  if (!id) return notFound;

  if (isPending) {
    return (
      <div className="browse-gutter space-y-4 pt-24">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (isError) {
    if (isNotFoundError(error)) return notFound;
    return <PageError error={error} onRetry={() => void refetch()} />;
  }

  if (!matter) return notFound;

  return (
    <>
      <Billboard
        variant="detail"
        identifier={matter.case_number}
        title={matter.matter_title}
        description={
          [matter.courts?.name, matter.magisterial_districts?.name].filter(Boolean).join(" · ") ||
          undefined
        }
        // The status itself has one home, the Overview status row, as the
        // editable select or (read-only) a single badge. It used to appear
        // here and in the action row as well.
        badges={isBinned ? ["In the bin"] : undefined}
        tone="docket"
        imageUrl={matter.cover_image_path ? coverUrls?.[matter.cover_image_path] : undefined}
        tourId="matter-header"
        primaryAction={{ label: back.label, onClick: () => navigate(back.to) }}
        // "Edit details" deliberately lives only in the action row below,
        // next to Bookmark and Move to bin — it was previously rendered
        // here as well, so the same control appeared twice on screen at
        // once.
      />
      <div className="browse-gutter relative z-10 -mt-6 space-y-4 pb-20">
        {isBinned && matter.deleted_at && (
          <Alert variant="destructive" role="status">
            <p className="font-medium text-foreground">This file is in the bin</p>
            <p className="mt-1 text-muted-foreground">
              Permanently deleted after{" "}
              {formatDateTime(docketBinPurgeAt(matter.deleted_at).toISOString())} (
              {docketBinDaysLabel(matter.deleted_at)}). Restore it to work on it again
              {canManage ? ", or empty it now" : ""}.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {canEdit && (
                <Button
                  size="sm"
                  onClick={() => restoreMatter.mutate(matter.id)}
                  disabled={restoreMatter.isPending}
                >
                  <RotateCcw className="h-4 w-4" />
                  Restore
                </Button>
              )}
              {canManage && (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setPurgeOpen(true)}
                  disabled={purgeMatter.isPending}
                >
                  Empty now
                </Button>
              )}
              <Button size="sm" variant="ghost" asChild>
                <Link to={ROUTES.docketBin}>Open bin</Link>
              </Button>
            </div>
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <BookmarkToggle entityType="docket_matter" entityId={matter.id} />
          <Button size="sm" variant="ghost" onClick={() => setNoteOpen(true)}>
            <StickyNote className="h-3.5 w-3.5" />
            New bench note
          </Button>
          {liveEdit && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)}>
                <Pencil className="h-3.5 w-3.5" />
                Edit details
              </Button>
              {canManage && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive-text hover:text-destructive-text"
                  onClick={handleMoveToBin}
                  disabled={binMatter.isPending}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Move to bin
                </Button>
              )}
            </>
          )}
        </div>

        <Tabs
          value={tab}
          onValueChange={(value) => {
            const next = new URLSearchParams(searchParams);
            if (value === "overview") next.delete("tab");
            else next.set("tab", value);
            setSearchParams(next, { replace: true });
          }}
          className="w-full"
        >
          <TabsList
            className="sticky top-[calc(68px+env(safe-area-inset-top)+var(--offline-banner-h))] z-20 bg-background/85 backdrop-blur-md hc:bg-background"
            data-tour="matter-tabs"
          >
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="parties">Parties</TabsTrigger>
            <TabsTrigger value="tags">Tags</TabsTrigger>
            <TabsTrigger value="judgments">Judgments</TabsTrigger>
            <TabsTrigger value="case-law">Case Law</TabsTrigger>
            <TabsTrigger value="documents">Documents</TabsTrigger>
            <TabsTrigger value="sharing">Sharing</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <OverviewSection key={matter.id} matter={matter} />
          </TabsContent>
          <TabsContent value="parties">
            <PartiesSection matterId={matter.id} frozen={isBinned} />
          </TabsContent>
          <TabsContent value="tags">
            <TagsSection matterId={matter.id} frozen={isBinned} />
          </TabsContent>
          <TabsContent value="judgments">
            <JudgmentsSection matterId={matter.id} frozen={isBinned} />
          </TabsContent>
          <TabsContent value="case-law">
            <CaseLawSection matterId={matter.id} />
          </TabsContent>
          <TabsContent value="documents">
            <DocumentsPanel entityType="docket_matter" entityId={matter.id} canUpload={liveEdit} />
          </TabsContent>
          <TabsContent value="sharing">
            <SharingSection matterId={matter.id} frozen={isBinned} />
          </TabsContent>
        </Tabs>
      </div>

      <EditDocketMatterDetailsDialog open={editOpen} onOpenChange={setEditOpen} matter={matter} />
      <CreateBenchNoteDialog
        open={noteOpen}
        onOpenChange={setNoteOpen}
        defaultParent={{
          entityType: "docket_matter",
          entityId: matter.id,
          label: `${matter.case_number} · ${matter.matter_title}`,
        }}
      />
      <AlertDialog
        open={purgeOpen}
        onOpenChange={setPurgeOpen}
        title="Permanently delete this matter?"
        description="This can't be undone. The file and its hearings, parties, tags, shares and documents are deleted. Linked judgments, case law and bench notes are kept."
        confirmLabel="Empty now"
        isConfirming={purgeMatter.isPending}
        onConfirm={() => {
          purgeMatter.mutate(matter.id, {
            onSuccess: () => {
              setPurgeOpen(false);
              navigate(ROUTES.docketBin);
            },
          });
        }}
      />
    </>
  );
}
