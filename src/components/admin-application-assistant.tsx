import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  getApplicationAssistant,
  runApplicationAssistant,
} from "@/lib/application-assistant.functions";
import { RECOMMENDATION_LABEL, type AssistantDocument } from "@/lib/application-assistant";
import { DOCUMENT_KIND_LABEL } from "@/lib/application-verification";

/**
 * The assistant's review of one application: a summary, what it read from each
 * document, flags, and a suggestion with a drafted email. It only advises.
 * Approving, rejecting and sending stay with the admin.
 */
export function AdminApplicationAssistant({
  applicationId,
  onUseDraft,
}: {
  applicationId: string;
  onUseDraft: (draft: { subject: string; message: string }) => void;
}) {
  const load = useServerFn(getApplicationAssistant);
  const run = useServerFn(runApplicationAssistant);
  const queryClient = useQueryClient();
  const key = ["admin-applications", "assistant", applicationId];

  const state = useQuery({
    queryKey: key,
    queryFn: () => load({ data: { id: applicationId } }),
  });

  const review = useMutation({
    mutationFn: () => run({ data: { id: applicationId } }),
    onSuccess: (result) => {
      queryClient.setQueryData(key, result);
      void queryClient.invalidateQueries({ queryKey: ["admin-applications", "audit"] });
    },
    onError: (error: Error) => toast.error(error.message || "The review could not be run."),
  });

  // The first time the panel is opened for an application with no review yet,
  // run one without making the admin press a button.
  const started = useRef(false);
  const needsFirstRun = state.data?.available === true && state.data.run === null;
  const startReview = review.mutate;
  useEffect(() => {
    if (needsFirstRun && !started.current) {
      started.current = true;
      startReview();
    }
  }, [needsFirstRun, startReview]);

  const data = state.data;
  const latest = data?.run ?? null;
  const working = review.isPending;

  const tone =
    latest?.recommendation === "ready_to_approve"
      ? "border-success text-success"
      : latest?.recommendation === "ask_for_more"
        ? "border-primary text-primary"
        : "border-destructive text-destructive";

  return (
    <section className="mt-4 grid gap-4 border-t border-border pt-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-display text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            Assistant
          </p>
          <p className="text-muted-foreground">
            An AI tool's reading of this application. It only advises: you approve, reject and send.
            It cannot tell a forged document from a real one, and it only sees replies that arrive
            on this page.
          </p>
        </div>
        {data?.available !== false && (
          <button
            type="button"
            onClick={() => review.mutate()}
            disabled={working || state.isPending}
            className="rounded-sm border border-border-strong px-3 py-2 font-display text-xs font-semibold uppercase tracking-widest hover:border-primary hover:text-primary disabled:opacity-50"
          >
            {working ? "Reviewing…" : latest ? "Re-check" : "Run review"}
          </button>
        )}
      </div>

      {state.isPending && <p className="text-muted-foreground">Loading…</p>}
      {state.isError && (
        <p className="text-destructive">The assistant's review could not be loaded.</p>
      )}
      {data?.available === false && (
        <p className="text-muted-foreground">
          No AI service is set up for this site, so the assistant is switched off.
        </p>
      )}
      {working && !latest && (
        <p className="text-muted-foreground">
          Reading the application and its documents. This can take up to a minute.
        </p>
      )}

      {latest && data?.stale && !working && (
        <p className="rounded-sm border border-primary px-3 py-2 text-foreground">
          Something changed after this review (a new document, a resubmission, an email you sent or
          a reply). Press Re-check.
        </p>
      )}

      {latest?.outcome === "failed" && (
        <p className="rounded-sm border border-destructive px-3 py-2 text-foreground">
          The last review did not finish: {latest.error ?? "unknown problem"} Nothing was changed.
        </p>
      )}

      {latest?.outcome === "ok" && latest.recommendation && (
        <>
          <div className="grid gap-2">
            <p>
              <span
                className={`mr-2 inline-block rounded-sm border px-2 py-1 font-display text-xs font-semibold uppercase tracking-widest ${tone}`}
              >
                Suggests: {RECOMMENDATION_LABEL[latest.recommendation]}
              </span>
              <span className="text-xs text-muted-foreground">
                Reviewed {new Date(latest.created_at).toLocaleString("en-GB")}
              </span>
            </p>
            <p className="text-foreground">{latest.summary}</p>
            {latest.reasons.length > 0 && (
              <ul className="list-disc pl-5 text-muted-foreground">
                {latest.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>

          {latest.flags.length > 0 && (
            <div className="grid gap-1">
              <p className="font-medium">Flags</p>
              <ul className="list-disc pl-5 text-foreground">
                {latest.flags.map((flag) => (
                  <li key={flag}>{flag}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid gap-2">
            <p className="font-medium">Documents</p>
            {latest.documents.length === 0 ? (
              <p className="text-muted-foreground">No documents have been uploaded.</p>
            ) : (
              <ul className="grid gap-2">
                {latest.documents.map((doc) => (
                  <DocumentReading key={doc.id} doc={doc} />
                ))}
              </ul>
            )}
          </div>

          {latest.draft_body && (
            <div className="grid gap-2">
              <p className="font-medium">Drafted email to the firm</p>
              <div className="whitespace-pre-line rounded-sm border border-border bg-background p-3 text-foreground">
                {latest.draft_body}
              </div>
              <div>
                <button
                  type="button"
                  onClick={() =>
                    onUseDraft({
                      subject: latest.draft_subject ?? "",
                      message: latest.draft_body ?? "",
                    })
                  }
                  className="rounded-sm bg-primary px-4 py-2 font-display text-xs font-semibold uppercase tracking-widest text-primary-foreground"
                >
                  Use this draft
                </button>
                <span className="ml-3 text-xs text-muted-foreground">
                  Opens it in the email box to edit. Nothing is sent until you press Send.
                </span>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function DocumentReading({ doc }: { doc: AssistantDocument }) {
  const label = DOCUMENT_KIND_LABEL[doc.kind] ?? doc.kind;
  const facts: Array<[string, string | null]> = [
    ["Shows", doc.what_it_is],
    ["Name on it", doc.name_on_document],
    ["Insurer", doc.insurer],
    ["Cover", doc.cover_amount],
    [
      "Expires",
      doc.expiry_date
        ? new Date(`${doc.expiry_date}T12:00:00Z`).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          })
        : null,
    ],
    [
      "Name matches application",
      doc.name_matches === "yes"
        ? "Yes"
        : doc.name_matches === "no"
          ? "No"
          : doc.name_matches === "unclear"
            ? "Unclear"
            : null,
    ],
    ["Notes", doc.notes],
  ];
  return (
    <li className="rounded-sm border border-border p-3">
      <p className="font-medium text-foreground">
        {label} <span className="font-normal text-muted-foreground">· {doc.file_name}</span>
      </p>
      {doc.read ? (
        <dl className="mt-1 grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
          {facts
            .filter(([, value]) => value)
            .map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="text-foreground">{value}</dd>
              </div>
            ))}
        </dl>
      ) : (
        <p className="mt-1 text-muted-foreground">Not read. {doc.not_read_reason}</p>
      )}
    </li>
  );
}
