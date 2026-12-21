import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Section, SectionHead } from "@/components/layout-bits";
import { useAuth } from "@/hooks/use-auth";
import { isAdminQuery } from "@/lib/queries";
import {
  listAdminJobs,
  reviewJob,
  setJobOpen,
  type AdminJob,
  type AdminJobFilter,
} from "@/lib/admin-jobs.functions";
import { JOB_REVIEW_LABEL, MAX_REVIEW_NOTE } from "@/lib/job-review";

export const Route = createFileRoute("/admin/jobs")({
  head: () => ({
    meta: [
      { title: "Jobs — admin | TradesmanFinder" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: AdminJobs,
});

function AdminJobs() {
  const { user, loading } = useAuth();
  const { data: isAdmin, isPending } = useQuery({ ...isAdminQuery(user?.id), enabled: !loading });

  if (loading || (user && isPending)) {
    return (
      <Section>
        <p className="text-muted-foreground">Checking your access…</p>
      </Section>
    );
  }
  if (!user || !isAdmin) {
    return (
      <Section>
        <div className="max-w-xl rounded-md border border-border bg-card p-8">
          <h1 className="text-2xl">{user ? "Admins only" : "Sign in required"}</h1>
          <p className="mt-3 text-muted-foreground">
            {user
              ? "Your account does not hold the admin role."
              : "The admin area is only open to signed-in admins."}
          </p>
          {!user && (
            <Link
              to="/signin"
              search={{ redirect: "/admin/jobs" }}
              className="mt-6 inline-flex rounded-sm bg-primary px-5 py-2.5 font-display text-sm font-semibold text-primary-foreground shadow-ember hover:brightness-110"
            >
              Sign in
            </Link>
          )}
        </div>
      </Section>
    );
  }
  return <JobsPage />;
}

const FILTERS: { key: AdminJobFilter; label: string }[] = [
  { key: "pending", label: "Waiting for review" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Not listed" },
  { key: "all", label: "All" },
];

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

function JobsPage() {
  const [filter, setFilter] = useState<AdminJobFilter>("pending");
  const { data, isPending, error } = useQuery({
    queryKey: ["admin", "jobs", filter],
    queryFn: () => listAdminJobs({ data: { filter } }),
  });

  return (
    <Section>
      <Link to="/admin" className="text-sm text-primary hover:underline">
        ← Admin home
      </Link>
      <div className="mt-4">
        <SectionHead
          eyebrow="Admin"
          title="Jobs"
          sub="Every posted job waits here until you approve it. Firms cannot see a job, respond to it or be invited to quote until it is approved."
        />
      </div>

      <div className="mt-6 flex flex-wrap gap-2" role="tablist" aria-label="Filter jobs">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={filter === item.key}
            onClick={() => setFilter(item.key)}
            className={`rounded-sm border px-4 py-2 text-sm font-semibold ${
              filter === item.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border-strong hover:bg-muted"
            }`}
          >
            {item.label}
            {item.key === "pending" && data ? ` (${data.waiting})` : ""}
          </button>
        ))}
      </div>

      {isPending && <p className="mt-8 text-muted-foreground">Loading jobs…</p>}
      {error && (
        <p role="alert" className="mt-8 text-destructive">
          {(error as Error).message}
        </p>
      )}
      {data && data.jobs.length === 0 && (
        <p className="mt-8 text-muted-foreground">
          {filter === "pending" ? "No jobs are waiting for review." : "No jobs here."}
        </p>
      )}
      <ul className="mt-8 grid gap-5">
        {(data?.jobs ?? []).map((job) => (
          <li key={job.id}>
            <JobCard job={job} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function JobCard({ job }: { job: AdminJob }) {
  const queryClient = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState(job.review_note ?? "");
  const [notify, setNotify] = useState(true);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin", "jobs"] });

  const review = useMutation({
    mutationFn: (decision: "approved" | "rejected") =>
      reviewJob({ data: { jobId: job.id, decision, note, notify } }),
    onSuccess: async (result) => {
      toast.success(
        `${result.reviewStatus === "approved" ? "Approved: firms can now see it" : "Not listed"}${
          result.emailed ? ". The homeowner has been emailed." : "."
        }`,
      );
      setRejecting(false);
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const openClose = useMutation({
    mutationFn: (open: boolean) => setJobOpen({ data: { jobId: job.id, open } }),
    onSuccess: async (result) => {
      toast.success(result.status === "open" ? "Job reopened" : "Job closed");
      await refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const busy = review.isPending || openClose.isPending;
  const tone =
    job.review_status === "approved"
      ? "text-success"
      : job.review_status === "rejected"
        ? "text-destructive"
        : "text-primary";

  return (
    <article className="rounded-md border border-border bg-card p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-xl">{job.title}</h2>
        <p className={`font-display text-sm font-semibold ${tone}`}>
          {JOB_REVIEW_LABEL[job.review_status]}
          {job.status !== "open" ? ` · ${job.status}` : ""}
        </p>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {job.reference} · {job.trade} · {job.postcode} · posted {when(job.created_at)}
      </p>

      <p className="mt-4 whitespace-pre-line text-sm leading-relaxed">{job.description}</p>

      {job.photos.length > 0 && (
        <ul className="mt-4 flex flex-wrap gap-3">
          {job.photos.map((src, index) => (
            <li key={src}>
              <a href={src} target="_blank" rel="noreferrer">
                <img
                  src={src}
                  alt={`Photo ${index + 1} added by the homeowner`}
                  className="h-24 w-24 rounded-sm border border-border object-cover"
                />
              </a>
            </li>
          ))}
        </ul>
      )}

      <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-4">
        <div>
          <dt className="eyebrow">When</dt>
          <dd className="mt-1">{job.timing}</dd>
        </div>
        <div>
          <dt className="eyebrow">Budget</dt>
          <dd className="mt-1">{job.budget_band}</dd>
        </div>
        <div>
          <dt className="eyebrow">Posted by</dt>
          <dd className="mt-1">
            {job.contact_name}
            <br />
            <a className="text-primary hover:underline" href={`mailto:${job.contact_email}`}>
              {job.contact_email}
            </a>
            <br />
            <span className="text-muted-foreground">
              {job.has_account ? "Has an account" : "No account"}
            </span>
          </dd>
        </div>
        <div>
          <dt className="eyebrow">Firms interested</dt>
          <dd className="mt-1">{job.interest_count}</dd>
        </div>
      </dl>

      {job.reviewed_at && (
        <p className="mt-4 text-xs text-muted-foreground">
          {JOB_REVIEW_LABEL[job.review_status]} on {when(job.reviewed_at)}
          {job.reviewed_by_email ? ` by ${job.reviewed_by_email}` : ""}
          {job.review_note ? `. Reason given: ${job.review_note}` : ""}
        </p>
      )}

      {rejecting ? (
        <div className="mt-5 border-t border-border pt-5">
          <label htmlFor={`reason-${job.id}`} className="eyebrow">
            Reason, shown to the homeowner
          </label>
          <textarea
            id={`reason-${job.id}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={MAX_REVIEW_NOTE}
            rows={3}
            placeholder="For example: the description does not say what work is needed."
            className="mt-2 w-full rounded-sm border border-input bg-background p-3 text-sm"
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || note.trim().length < 10}
              onClick={() => review.mutate("rejected")}
              className="rounded-sm bg-destructive px-4 py-2 text-sm font-semibold text-destructive-foreground disabled:opacity-60"
            >
              Confirm: do not list
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setRejecting(false)}
              className="rounded-sm border border-border-strong px-4 py-2 text-sm font-semibold hover:bg-muted"
            >
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border pt-5">
          {job.review_status !== "approved" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => review.mutate("approved")}
              className="rounded-sm bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              Approve: show to firms
            </button>
          )}
          {job.review_status !== "rejected" && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setRejecting(true)}
              className="rounded-sm border border-border-strong px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60"
            >
              Do not list…
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => openClose.mutate(job.status !== "open")}
            className="rounded-sm border border-border-strong px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-60"
          >
            {job.status === "open" ? "Close job" : "Reopen job"}
          </button>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            Email the homeowner the decision
          </label>
        </div>
      )}
    </article>
  );
}
