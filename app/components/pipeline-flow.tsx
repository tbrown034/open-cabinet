type Kind = "program" | "model" | "human" | "publish";

const STYLE: Record<Kind, string> = {
  program: "border-stone-400 bg-stone-50 text-stone-900",
  model: "border-dashed border-stone-400 bg-white text-stone-900",
  human: "border-amber-600 bg-amber-50 text-amber-900",
  publish: "border-stone-600 bg-stone-200 text-stone-900",
};

function Step({ kind, title, children }: { kind: Kind; title: string; children: React.ReactNode }) {
  return (
    <div className={`border px-5 py-4 ${STYLE[kind]}`}>
      <h3 className="font-semibold">{title}</h3>
      <div className="mt-1 text-sm leading-relaxed">{children}</div>
    </div>
  );
}

function Arrow({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center py-1 text-stone-500" aria-hidden="true">
      {label ? <span className="text-xs">{label}</span> : null}
      <span className="text-xl leading-none">↓</span>
    </div>
  );
}

export default function PipelineFlow() {
  return (
    <figure className="my-6" aria-labelledby="pipeline-title">
      <h3 id="pipeline-title" className="sr-only">How a filing gets added to the site</h3>
      <div className="mx-auto max-w-xl">
        <Step kind="program" title="1. Check OGE">
          <p>Scheduled checks run every day and email the owner when OGE posts a new filing.</p>
        </Step>
        <Arrow label="Email alert" />

        <Step kind="program" title="2. Ingest starts">
          <p>A second scheduled job reads the new filing the same day and prepares a proposed update. Nothing it reads is published until a person merges that update.</p>
        </Step>
        <Arrow />

        <Step kind="model" title="3. Claude extracts the rows">
          <p><a href="https://platform.claude.com/docs/en/build-with-claude/pdf-support" className="underline hover:text-stone-700">Claude PDF support</a> reads the filing and proposes transaction rows.</p>
        </Step>
        <Arrow />

        <Step kind="program" title="4. A second reader checks the rows">
          <p><strong>Readable PDF:</strong> <code>pdftotext</code> + column parser. <strong>Scanned PDF:</strong> Tesseract OCR. Code compares the result with Claude&rsquo;s rows.</p>
        </Step>
        <Arrow label="Does the comparison confirm the rows?" />

        <div className="grid gap-3 sm:grid-cols-2">
          <Step kind="program" title="Yes: two reads agree">
            <p>The program confirms the rows. Skip the fallback model.</p>
          </Step>
          <Step kind="model" title="OCR disagrees or cannot compare: fallback">
            <p>Another provider&rsquo;s model independently reads the PDF.</p>
            <p className="mt-2"><strong>Agrees with Claude:</strong> two reads agree.</p>
            <p className="mt-2"><strong>Disagrees or fails:</strong> hold for a person.</p>
          </Step>
        </div>
        <p className="mt-3 text-sm text-amber-900">A readable-PDF text mismatch goes directly to human review.</p>
        <Arrow label="Corroborated rows, or a recorded human resolution" />

        <div className="grid gap-3 sm:grid-cols-2">
          <Step kind="program" title="5. Prepare the update">
            <p>Two independent reads agree on every row, or a person&rsquo;s recorded decision resolves the exceptions.</p>
          </Step>
          <Step kind="human" title="Or hold for a person">
            <p>Read the source PDF, check the disagreement, record a decision and rerun the checks. Nothing from a held filing reaches the site.</p>
          </Step>
        </div>
        <Arrow />

        <Step kind="human" title="6. Owner approves publication">
          <p>Review and merge the proposed data update.</p>
        </Step>
        <Arrow />

        <Step kind="publish" title="7. Publish">
          <p>Publish the website, CSV and JSON. Subscriber email has a separate review and send step.</p>
        </Step>
      </div>

      <figcaption className="mx-auto mt-5 max-w-xl space-y-2 text-sm leading-relaxed text-neutral-500">
        <p>A row is marked Checked when two independent reads agree on it and no check that ran disagrees. Unresolved differences require human review.</p>
        <p>OCR does not have to agree when a fallback model provides corroboration.</p>
        <p>A page-image check also ran on filings through September 2026 and has been retired. Its verdicts stay on the rows it covered, which keep their status. It is not part of this pipeline.</p>
        <p>Publication requires owner approval.</p>
      </figcaption>
    </figure>
  );
}
